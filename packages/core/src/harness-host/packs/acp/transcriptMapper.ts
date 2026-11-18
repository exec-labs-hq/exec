import type * as acp from '@agentclientprotocol/sdk';
import { createHash } from 'node:crypto';

import type {
  AdapterEvent,
  AdapterEventSink,
  AdapterSession,
  FlowControlledAdapterEventSink,
} from '../../adapter.js';
import type { HarnessEvent } from '../../protocol.js';
import {
  appendThought,
  createAcpThoughtState,
  takeThoughtUpserts,
  thoughtItemId,
  type AcpThoughtState,
} from './thoughts.js';
import {
  inlinePreparedBlocks,
  itemUpsert,
  persistPreparedArtifacts,
  prepareJsonBlock,
  prepareTextBlock,
  TranscriptEmitter,
  type ArtifactContentClient,
  type PreparedContentBlock,
} from '../../transcriptV2.js';

type AcpUpdate = acp.SessionNotification['update'];
type ToolUpdate = Extract<AcpUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>;

export interface AcpTranscriptDescriptor {
  readonly harnessId: string;
  readonly toolFallbackLabel: string;
}

export interface AcpTranscriptSession extends AdapterSession {
  readonly transcriptProtocol: 'v1' | 'v2';
  activeExecTurnId: string | null;
}

interface MessageSnapshot {
  text: string;
  readonly content: acp.ContentBlock[];
}

const ACP_LOCATIONS_ORDINAL = 1_000_000;

interface ToolSnapshot {
  readonly toolCallId: string;
  title: string;
  kind?: acp.ToolKind | null;
  status?: acp.ToolCallStatus | null;
  content?: acp.ToolCallContent[] | null;
  locations?: acp.ToolCallLocation[] | null;
  rawInput?: unknown;
  hasRawInput: boolean;
  rawOutput?: unknown;
  hasRawOutput: boolean;
  revision: number;
  readonly blockVersions: Map<string, {
    fingerprint: string;
    revision: number;
    present: boolean;
    persistedFingerprint?: string;
  }>;
}

export interface AcpTranscriptState extends AcpThoughtState {
  readonly messages: Map<string, MessageSnapshot>;
  readonly tools: Map<string, ToolSnapshot>;
}

export function createAcpTranscriptState(): AcpTranscriptState {
  return { messages: new Map(), tools: new Map(), ...createAcpThoughtState() };
}

/**
 * The shared, vendor-neutral projection of stable ACP transcript primitives.
 * Vendor process control, catalogs, permissions, and quirks stay in each pack.
 */
export class AcpTranscriptMapper {
  private readonly transcript: TranscriptEmitter;

  constructor(
    private readonly descriptor: AcpTranscriptDescriptor,
    emit: AdapterEventSink,
    emitV2?: FlowControlledAdapterEventSink,
    private readonly content?: ArtifactContentClient,
  ) {
    this.transcript = new TranscriptEmitter(emit, emitV2);
  }

  async handleUpdate(
    session: AcpTranscriptSession,
    state: AcpTranscriptState,
    update: AcpUpdate,
    nextEventId: (prefix: string) => string,
  ): Promise<boolean> {
    if (update.sessionUpdate === 'agent_message_chunk') {
      const itemId = update.messageId ?? `turn-${session.activeExecTurnId ?? 'unbound'}`;
      const snapshot = state.messages.get(itemId) ?? { text: '', content: [] };
      if (update.content.type === 'text') {
        snapshot.text += update.content.text;
        this.transient(session, nextEventId(`delta:${itemId}`), {
          kind: 'message_delta',
          itemId,
          text: update.content.text,
        });
      } else {
        snapshot.content.push(update.content);
      }
      state.messages.set(itemId, snapshot);
      return true;
    }
    if (update.sessionUpdate === 'agent_thought_chunk') {
      if (update.content.type !== 'text' || update.content.text === '') return true;
      const itemId = thoughtItemId(state, update.messageId, session.activeExecTurnId);
      appendThought(state, itemId, update.content.text);
      this.transient(session, nextEventId(`reasoning:${itemId}`), {
        kind: 'reasoning_delta',
        itemId,
        text: update.content.text,
      });
      return true;
    }
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      await this.upsertTool(session, state, update);
      return true;
    }
    return false;
  }

  async upsertPermissionTool(
    session: AcpTranscriptSession,
    state: AcpTranscriptState,
    update: acp.ToolCallUpdate,
  ): Promise<void> {
    await this.upsertTool(session, state, {
      sessionUpdate: 'tool_call_update',
      ...update,
    });
  }

  async completeMessages(
    session: AcpTranscriptSession,
    state: AcpTranscriptState,
  ): Promise<void> {
    await this.completeThoughts(session, state);
    for (const [itemId, snapshot] of state.messages) {
      const prepared = prepareMessageBlocks(snapshot);
      await this.durable(session, `upsert:message/${itemId}:1`, itemUpsert({
        canonicalKey: `message/${itemId}`,
        nativeItemId: itemId,
        revision: 1,
        semanticType: 'assistant.message',
        normalizedStatus: 'succeeded',
        blocks: inlinePreparedBlocks(`message/${itemId}`, prepared),
      }));
      await persistPreparedArtifacts(
        this.content,
        session,
        session.activeExecTurnId,
        `message/${itemId}`,
        prepared,
      );
    }
    state.messages.clear();
  }

  private async upsertTool(
    session: AcpTranscriptSession,
    state: AcpTranscriptState,
    update: ToolUpdate,
  ): Promise<void> {
    // Reasoning that led to this tool is saved ahead of it, keeping the turn in order.
    await this.completeThoughts(session, state);
    const existing = state.tools.get(update.toolCallId);
    const snapshot: ToolSnapshot = existing ?? {
      toolCallId: update.toolCallId,
      title: this.descriptor.toolFallbackLabel,
      hasRawInput: false,
      hasRawOutput: false,
      revision: -1,
      blockVersions: new Map(),
    };
    snapshot.revision += 1;
    if ('title' in update) {
      snapshot.title = update.title ?? this.descriptor.toolFallbackLabel;
    }
    if ('kind' in update) snapshot.kind = update.kind;
    if ('status' in update) snapshot.status = update.status;
    if ('content' in update) snapshot.content = update.content;
    if ('locations' in update) snapshot.locations = update.locations;
    if (Object.hasOwn(update, 'rawInput') && update.rawInput !== undefined) {
      snapshot.hasRawInput = true;
      snapshot.rawInput = update.rawInput;
    }
    if (Object.hasOwn(update, 'rawOutput') && update.rawOutput !== undefined) {
      snapshot.hasRawOutput = true;
      snapshot.rawOutput = update.rawOutput;
    }
    state.tools.set(update.toolCallId, snapshot);

    const prepared = versionPreparedToolBlocks(
      snapshot,
      prepareToolBlocks(snapshot),
    );
    const normalizedStatus = normalizeToolStatus(snapshot.status);
    const artifactsToPersist = artifactsForPersistence(
      snapshot,
      prepared,
      normalizedStatus === 'succeeded' || normalizedStatus === 'failed',
    );
    await this.durable(session, `upsert:tool/${snapshot.toolCallId}:${snapshot.revision}`, itemUpsert({
      canonicalKey: `tool/${snapshot.toolCallId}`,
      nativeItemId: snapshot.toolCallId,
      revision: snapshot.revision,
      semanticType: 'tool.call',
      title: snapshot.title,
      normalizedStatus,
      ...(snapshot.status ? { nativeStatus: snapshot.status } : {}),
      blocks: inlinePreparedBlocks(`tool/${snapshot.toolCallId}`, prepared),
    }));
    await persistPreparedArtifacts(
      this.content,
      session,
      session.activeExecTurnId,
      `tool/${snapshot.toolCallId}`,
      artifactsToPersist,
    );
    markArtifactsPersisted(snapshot, artifactsToPersist);
    if (normalizedStatus === 'succeeded' || normalizedStatus === 'failed') {
      state.tools.delete(snapshot.toolCallId);
    }
  }

  /** Save pending reasoning, superseding its live deltas, and start a new reasoning run. */
  private async completeThoughts(session: AcpTranscriptSession, state: AcpTranscriptState): Promise<void> {
    for (const upsert of takeThoughtUpserts(state)) {
      if (upsert.kind === 'item_upsert') await this.durable(session, `upsert:${upsert.canonicalKey}:1`, upsert);
    }
  }

  private transient(session: AcpTranscriptSession, eventId: string, event: HarnessEvent): void {
    this.transcript.transient(session, adapterEvent(session, eventId, event));
  }

  private durable(
    session: AcpTranscriptSession,
    eventId: string,
    event: HarnessEvent,
  ): Promise<void> {
    return this.transcript.durable(session, adapterEvent(session, eventId, event));
  }
}

function versionPreparedToolBlocks(
  snapshot: ToolSnapshot,
  candidates: readonly PreparedContentBlock[],
): PreparedContentBlock[] {
  const present = new Set<string>();
  const prepared = candidates.map((candidate) => {
    const blockKey = candidate.block?.blockKey ?? candidate.artifact?.blockKey;
    if (!blockKey) throw new Error('prepared tool block has no identity');
    present.add(blockKey);
    const fingerprint = preparedBlockFingerprint(candidate);
    const previous = snapshot.blockVersions.get(blockKey);
    const changed = !previous || !previous.present || previous.fingerprint !== fingerprint;
    const revision = previous ? previous.revision + (changed ? 1 : 0) : 0;
    snapshot.blockVersions.set(blockKey, {
      fingerprint,
      revision,
      present: true,
      ...(previous?.persistedFingerprint
        ? { persistedFingerprint: previous.persistedFingerprint }
        : {}),
    });
    const versioned: PreparedContentBlock = {
      ...(candidate.block ? { block: { ...candidate.block, revision } } : {}),
      ...(candidate.artifact ? { artifact: { ...candidate.artifact, revision } } : {}),
    };
    return versioned;
  });
  for (const [blockKey, version] of snapshot.blockVersions) {
    if (!present.has(blockKey)) version.present = false;
  }
  return prepared;
}

function artifactsForPersistence(
  snapshot: ToolSnapshot,
  prepared: readonly PreparedContentBlock[],
  terminal: boolean,
): PreparedContentBlock[] {
  return prepared.filter((candidate) => {
    if (!candidate.artifact) return false;
    const version = snapshot.blockVersions.get(candidate.block?.blockKey ?? candidate.artifact.blockKey);
    return version !== undefined
      && version.persistedFingerprint !== version.fingerprint
      && (version.persistedFingerprint === undefined || terminal);
  });
}

function markArtifactsPersisted(
  snapshot: ToolSnapshot,
  persisted: readonly PreparedContentBlock[],
): void {
  for (const candidate of persisted) {
    if (!candidate.artifact) continue;
    const version = snapshot.blockVersions.get(candidate.block?.blockKey ?? candidate.artifact.blockKey);
    if (version) version.persistedFingerprint = version.fingerprint;
  }
}

function preparedBlockFingerprint(prepared: PreparedContentBlock): string {
  const digest = createHash('sha256');
  if (prepared.artifact) {
    const { revision: _revision, bytes, ...identity } = prepared.artifact;
    digest.update('artifact\0').update(JSON.stringify(identity)).update('\0').update(bytes);
  } else if (prepared.block) {
    const { revision: _revision, ...block } = prepared.block;
    digest.update('inline\0').update(JSON.stringify(block));
  }
  return digest.digest('hex');
}

function adapterEvent(
  session: AcpTranscriptSession,
  eventId: string,
  event: HarnessEvent,
): AdapterEvent {
  return {
    eventId: `${session.sessionId}:${eventId}`,
    bindingGeneration: session.bindingGeneration,
    event,
  };
}

function prepareMessageBlocks(snapshot: MessageSnapshot): PreparedContentBlock[] {
  const prepared: PreparedContentBlock[] = [];
  if (snapshot.text !== '') {
    prepared.push(prepareTextBlock('text', 'assistant.text', snapshot.text, 1));
  }
  snapshot.content.forEach((content, index) => {
    prepared.push(prepareJsonBlock(
      `content-${index}`,
      `assistant.content.${content.type}`,
      content,
      1,
      index + 1,
      content.type,
      'output',
    ));
  });
  return prepared;
}

function prepareToolBlocks(snapshot: ToolSnapshot): PreparedContentBlock[] {
  const prepared: PreparedContentBlock[] = [];
  if (snapshot.hasRawInput) {
    prepared.push(prepareValue(
      'raw-input',
      'tool.input',
      snapshot.rawInput,
      snapshot.revision,
      0,
      'Input',
      'input',
    ));
  }
  if (snapshot.hasRawOutput) {
    prepared.push(prepareValue(
      'raw-output',
      'tool.output',
      snapshot.rawOutput,
      snapshot.revision,
      1,
      'Output',
      snapshot.kind === 'execute' ? 'tool_output' : 'output',
    ));
  }
  for (const [index, content] of (snapshot.content ?? []).entries()) {
    if (content.type === 'content' && content.content.type === 'text') {
      prepared.push(prepareTextBlock(
        `content-${index}`,
        'tool.output.text',
        content.content.text,
        snapshot.revision,
        index + 2,
        'Output',
        snapshot.kind === 'execute' ? 'tool_output' : 'output',
      ));
    } else {
      const semanticType = content.type === 'diff'
        ? 'file.change'
        : content.type === 'terminal'
          ? 'tool.terminal'
          : `tool.output.${content.content.type}`;
      prepared.push(prepareJsonBlock(
        `content-${index}`,
        semanticType,
        content,
        snapshot.revision,
        index + 2,
        content.type === 'diff' ? 'File change' : 'Output',
        content.type === 'diff' ? 'patch' : 'output',
      ));
    }
  }
  if (snapshot.locations && snapshot.locations.length > 0) {
    // Locations are a trailing family whose arrival must never renumber an
    // already committed content block. The protocol frame bound keeps content
    // counts far below this reserved ordinal.
    prepared.push(prepareJsonBlock(
      'locations',
      'tool.locations',
      snapshot.locations,
      snapshot.revision,
      ACP_LOCATIONS_ORDINAL,
      'Locations',
      'source',
    ));
  }
  return prepared;
}

function prepareValue(
  blockKey: string,
  semanticType: string,
  value: unknown,
  revision: number,
  ordinal: number,
  label: string,
  relation: string,
): PreparedContentBlock {
  return typeof value === 'string'
    ? prepareTextBlock(blockKey, semanticType, value, revision, ordinal, label, relation)
    : prepareJsonBlock(blockKey, semanticType, value, revision, ordinal, label, relation);
}

function normalizeToolStatus(
  status: acp.ToolCallStatus | null | undefined,
): 'working' | 'succeeded' | 'failed' | 'unknown' {
  if (status === 'completed') return 'succeeded';
  if (status === 'failed') return 'failed';
  if (status === 'pending' || status === 'in_progress') return 'working';
  return 'unknown';
}
