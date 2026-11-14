import { createHash } from 'node:crypto';

import type { ProcessResult } from '../../../reliability/processSupervisor.js';
import type {
  AdapterEvent,
  AdapterEventSink,
  AdapterSession,
  FlowControlledAdapterEventSink,
} from '../../adapter.js';
import type { HarnessContentBlockV1, HarnessEvent, HarnessFailure } from '../../protocol.js';
import {
  inlineJsonBlock,
  itemUpsert,
  TranscriptEmitter,
  type ArtifactContentClient,
  type ArtifactContentWriter,
} from '../../transcriptV2.js';

const MAX_BATCH_STREAM_BYTES = 128 * 1024 * 1024;
const MAX_CONTENT_CHUNK_BYTES = 256 * 1024;

export interface ProcessBatchTranscriptSession extends AdapterSession {
  readonly transcriptProtocol: 'v1' | 'v2';
  activeExecTurnId: string | null;
}

export interface ProcessBatchDescriptor {
  readonly semanticNamespace: string;
  readonly processTitle: string;
  readonly failureMessage: string;
  readonly timeoutMessage: string;
}

export interface ProcessBatchTurn {
  readonly execTurnId: string;
  readonly nativeTurnId: string;
  readonly stdout: (chunk: Uint8Array) => Promise<void>;
  readonly stderr: (chunk: Uint8Array) => Promise<void>;
}

interface InternalTurn extends ProcessBatchTurn {
  readonly processCanonicalKey: string;
  readonly responseCanonicalKey: string;
  readonly stdoutStream: LazyArtifactStream;
  readonly stderrStream: LazyArtifactStream;
}

/** Shared lossless transcript projection for owned process-per-task harnesses. */
export class ProcessBatchTranscriptMapper {
  private readonly transcript: TranscriptEmitter;

  constructor(
    emit: AdapterEventSink,
    emitV2: FlowControlledAdapterEventSink | undefined,
    private readonly content: ArtifactContentClient | undefined,
    private readonly descriptor: ProcessBatchDescriptor,
  ) {
    this.transcript = new TranscriptEmitter(emit, emitV2);
  }

  async begin(
    session: ProcessBatchTranscriptSession,
    execTurnId: string,
    nativeTurnId: string,
  ): Promise<ProcessBatchTurn> {
    if (!this.content) throw new Error('V2 batch transcript content sink is unavailable');
    const processCanonicalKey = `turn/${execTurnId}/process`;
    const responseCanonicalKey = `turn/${execTurnId}/stdout`;
    await this.durable(session, execTurnId, `${nativeTurnId}:started`, {
      kind: 'turn', nativeTurnId, status: 'started',
    });
    await this.durable(session, execTurnId, `upsert:${processCanonicalKey}:0`, itemUpsert({
      canonicalKey: processCanonicalKey,
      revision: 0,
      semanticType: `${this.descriptor.semanticNamespace}.process`,
      title: this.descriptor.processTitle,
      normalizedStatus: 'working',
      nativeStatus: 'running',
      blocks: [],
    }));
    this.coalesced(session, execTurnId, `phase:${execTurnId}:working`, {
      kind: 'phase_changed', phase: 'working',
    });

    const stdoutStream = new LazyArtifactStream(async () => {
      await this.durable(session, execTurnId, `upsert:${responseCanonicalKey}:0`, itemUpsert({
        canonicalKey: responseCanonicalKey,
        revision: 0,
        semanticType: 'assistant.message',
        title: `${this.descriptor.processTitle} output`,
        normalizedStatus: 'working',
        nativeStatus: 'streaming',
        blocks: [batchArtifactBlock(
          responseCanonicalKey,
          'stdout',
          'process.stdout',
          'Output',
          'tool_output',
          0,
          0,
        )],
      }));
      return this.openStream(
        session,
        execTurnId,
        responseCanonicalKey,
        'stdout',
        'process.stdout',
        'Output',
        'tool_output',
      );
    });
    const stderrStream = new LazyArtifactStream(async () => {
      await this.durable(session, execTurnId, `upsert:${processCanonicalKey}:1`, itemUpsert({
        canonicalKey: processCanonicalKey,
        revision: 1,
        semanticType: `${this.descriptor.semanticNamespace}.process`,
        title: this.descriptor.processTitle,
        normalizedStatus: 'working',
        nativeStatus: 'running',
        blocks: [batchArtifactBlock(
          processCanonicalKey,
          'stderr',
          'process.stderr',
          'Diagnostics',
          'error',
          1,
          0,
        )],
      }));
      return this.openStream(
        session,
        execTurnId,
        processCanonicalKey,
        'stderr',
        'process.stderr',
        'Diagnostics',
        'error',
      );
    });
    const turn: InternalTurn = {
      execTurnId,
      nativeTurnId,
      processCanonicalKey,
      responseCanonicalKey,
      stdoutStream,
      stderrStream,
      stdout: (chunk) => stdoutStream.write(chunk),
      stderr: (chunk) => stderrStream.write(chunk),
    };
    return turn;
  }

  async finish(
    session: ProcessBatchTranscriptSession,
    turn: ProcessBatchTurn,
    result: ProcessResult,
    failureOverride?: HarnessFailure,
  ): Promise<void> {
    const internal = turn as InternalTurn;
    const partial = result.terminalState === 'cancelled' || result.terminalState === 'timed_out';
    await Promise.all([
      internal.stdoutStream.finish(partial || internal.stdoutStream.failed),
      internal.stderrStream.finish(partial || internal.stderrStream.failed),
    ]);
    const normalizedStatus = normalizeStatus(result.terminalState);
    if (internal.stdoutStream.started) {
      await this.durable(session, turn.execTurnId, `upsert:${internal.responseCanonicalKey}:1`, itemUpsert({
        canonicalKey: internal.responseCanonicalKey,
        revision: 1,
        semanticType: 'assistant.message',
        title: `${this.descriptor.processTitle} output`,
        normalizedStatus,
        nativeStatus: result.terminalState,
        blocks: [batchArtifactBlock(
          internal.responseCanonicalKey,
          'stdout',
          'process.stdout',
          'Output',
          'tool_output',
          0,
          0,
        )],
      }));
    }
    const processRevision = internal.stderrStream.started ? 2 : 1;
    const processBlocks = [
      ...(internal.stderrStream.started ? [batchArtifactBlock(
        internal.processCanonicalKey,
        'stderr',
        'process.stderr',
        'Diagnostics',
        'error',
        1,
        0,
      )] : []),
      inlineJsonBlock(
        'result',
        'process.result',
        {
          exitCode: result.exitCode,
          signal: result.signal,
          durationMs: result.durationMs,
          ...(result.timedOutBy ? { timedOutBy: result.timedOutBy } : {}),
        },
        processRevision,
        1,
        'Result',
      ),
    ];
    await this.durable(session, turn.execTurnId, `upsert:${internal.processCanonicalKey}:${processRevision}`, itemUpsert({
      canonicalKey: internal.processCanonicalKey,
      revision: processRevision,
      semanticType: `${this.descriptor.semanticNamespace}.process`,
      title: this.descriptor.processTitle,
      normalizedStatus,
      nativeStatus: result.terminalState,
      blocks: processBlocks,
    }));

    const terminalStatus = result.terminalState === 'succeeded'
      ? 'completed'
      : result.terminalState === 'cancelled'
        ? 'cancelled'
        : 'failed';
    if (terminalStatus === 'failed') {
      await this.durable(session, turn.execTurnId, `error:${turn.execTurnId}`, {
        kind: 'error',
        failure: result.terminalState === 'timed_out'
          ? { code: 'timeout', message: this.descriptor.timeoutMessage, retryable: true }
          : failureOverride ?? {
              code: 'native_protocol_error',
              message: this.descriptor.failureMessage,
              retryable: true,
            },
      });
    }
    await this.durable(session, turn.execTurnId, `${turn.nativeTurnId}:${terminalStatus}`, {
      kind: 'turn', nativeTurnId: turn.nativeTurnId, status: terminalStatus,
    });
    this.coalesced(session, null, `phase:${turn.execTurnId}:terminal`, {
      kind: 'phase_changed', phase: terminalStatus === 'failed' ? 'failed' : 'idle',
    });
  }

  async fail(
    session: ProcessBatchTranscriptSession,
    turn: ProcessBatchTurn,
    bindingExit?: AdapterEvent['bindingExit'],
  ): Promise<void> {
    const internal = turn as InternalTurn;
    await Promise.all([
      internal.stdoutStream.finish(true),
      internal.stderrStream.finish(true),
    ]);
    if (internal.stdoutStream.started) {
      await this.durable(session, turn.execTurnId, `upsert:${internal.responseCanonicalKey}:2`, itemUpsert({
        canonicalKey: internal.responseCanonicalKey,
        revision: 2,
        semanticType: 'assistant.message',
        title: `${this.descriptor.processTitle} output`,
        normalizedStatus: 'failed',
        nativeStatus: 'failed',
        blocks: [batchArtifactBlock(
          internal.responseCanonicalKey,
          'stdout',
          'process.stdout',
          'Output',
          'tool_output',
          0,
          0,
        )],
      }));
    }
    const processRevision = internal.stderrStream.started ? 3 : 2;
    await this.durable(session, turn.execTurnId, `upsert:${internal.processCanonicalKey}:${processRevision}`, itemUpsert({
      canonicalKey: internal.processCanonicalKey,
      revision: processRevision,
      semanticType: `${this.descriptor.semanticNamespace}.process`,
      title: this.descriptor.processTitle,
      normalizedStatus: 'failed',
      nativeStatus: 'failed',
      blocks: internal.stderrStream.started ? [batchArtifactBlock(
        internal.processCanonicalKey,
        'stderr',
        'process.stderr',
        'Diagnostics',
        'error',
        1,
        0,
      )] : [],
    }));
    await this.durable(session, turn.execTurnId, `error:${turn.execTurnId}`, {
      kind: 'error',
      failure: {
        code: 'native_protocol_error',
        message: this.descriptor.failureMessage,
        retryable: true,
      },
    });
    await this.durable(session, turn.execTurnId, `${turn.nativeTurnId}:failed`, {
      kind: 'turn', nativeTurnId: turn.nativeTurnId, status: 'failed',
    });
    this.coalesced(session, null, `phase:${turn.execTurnId}:failed`, {
      kind: 'phase_changed', phase: 'failed',
    }, bindingExit);
  }

  private openStream(
    session: ProcessBatchTranscriptSession,
    execTurnId: string,
    ownerCanonicalKey: string,
    blockKey: string,
    semanticType: string,
    label: string,
    relation: string,
  ): Promise<ArtifactContentWriter> {
    if (!this.content) throw new Error('V2 batch transcript content sink is unavailable');
    return this.content.open({
      sessionId: session.sessionId,
      bindingGeneration: session.bindingGeneration,
      execTurnId,
      ownerCanonicalKey,
      artifactStreamKey: batchStreamKey(ownerCanonicalKey, blockKey),
      blockKey,
      ordinal: 0,
      contentModelVersion: 1,
      semanticType,
      label,
      revision: 0,
      mediaType: 'text/plain',
      relation,
      maximumBytes: MAX_BATCH_STREAM_BYTES,
    });
  }

  private durable(
    session: ProcessBatchTranscriptSession,
    execTurnId: string,
    eventId: string,
    event: HarnessEvent,
  ): Promise<void> {
    return this.transcript.durable(session, adapterEvent(session, execTurnId, eventId, event));
  }

  private coalesced(
    session: ProcessBatchTranscriptSession,
    execTurnId: string | null,
    eventId: string,
    event: HarnessEvent,
    bindingExit?: AdapterEvent['bindingExit'],
  ): void {
    this.transcript.coalesced(session, adapterEvent(session, execTurnId, eventId, event, bindingExit));
  }
}

class LazyArtifactStream {
  private writer: ArtifactContentWriter | null = null;
  private settled = false;
  started = false;
  failed = false;

  constructor(private readonly create: () => Promise<ArtifactContentWriter>) {}

  async write(chunk: Uint8Array): Promise<void> {
    if (this.settled) throw new Error('batch artifact stream is closed');
    if (chunk.byteLength === 0) return;
    try {
      if (!this.writer) {
        this.writer = await this.create();
        this.started = true;
      }
      for (let offset = 0; offset < chunk.byteLength; offset += MAX_CONTENT_CHUNK_BYTES) {
        await this.writer.write(chunk.subarray(offset, offset + MAX_CONTENT_CHUNK_BYTES));
      }
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }

  async finish(partial: boolean): Promise<void> {
    if (this.settled) return;
    this.settled = true;
    if (!this.writer) return;
    if (partial) await this.writer.abort();
    else await this.writer.close();
  }
}

function adapterEvent(
  session: ProcessBatchTranscriptSession,
  execTurnId: string | null,
  eventId: string,
  event: HarnessEvent,
  bindingExit?: AdapterEvent['bindingExit'],
): AdapterEvent {
  return {
    eventId: `${session.sessionId}:${eventId}`,
    bindingGeneration: session.bindingGeneration,
    ...(execTurnId ? { execTurnId } : {}),
    ...(bindingExit ? { bindingExit } : {}),
    event,
  };
}

function batchStreamKey(ownerCanonicalKey: string, blockKey: string): string {
  const digest = createHash('sha256')
    .update(ownerCanonicalKey)
    .update('\0')
    .update(blockKey)
    .digest('hex');
  return `batch-${digest}`;
}

function batchArtifactBlock(
  ownerCanonicalKey: string,
  blockKey: string,
  semanticType: string,
  label: string,
  relation: string,
  itemRevision: number,
  ordinal: number,
): HarnessContentBlockV1 {
  return {
    contentModelVersion: 1,
    blockKey,
    ordinal,
    revision: itemRevision,
    semanticType,
    relation,
    label,
    mediaType: 'text/plain',
    complete: false,
    storage: {
      kind: 'artifact',
      artifactStreamKey: batchStreamKey(ownerCanonicalKey, blockKey),
    },
  };
}

function normalizeStatus(
  status: ProcessResult['terminalState'],
): 'succeeded' | 'failed' | 'cancelled' {
  if (status === 'succeeded') return 'succeeded';
  if (status === 'cancelled') return 'cancelled';
  return 'failed';
}
