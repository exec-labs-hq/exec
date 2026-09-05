import { createHash } from 'node:crypto';

import type {
  AdapterEvent,
  AdapterEventSink,
  AdapterSession,
  FlowControlledAdapterEventSink,
} from './adapter.js';
import type {
  ContentFinalizedResult,
  ContentOpenRequest,
  HarnessContentBlockV1,
  HarnessEvent,
  ItemUpsertEvent,
} from './protocol.js';

const MAX_INLINE_TEXT_BYTES = 64 * 1024;
const MAX_INLINE_JSON_BYTES = 16 * 1024;
const MAX_CONTENT_CHUNK_BYTES = 256 * 1024;
const TRUNCATED_EDGE_BYTES = 32 * 1024;
const MAX_FULL_OUTPUT_PATH_BYTES = 4 * 1024;

/**
 * How many durable transcript events one session may have waiting for the pipe.
 *
 * The bound is what keeps a flooding vendor from growing this process without
 * limit. It is deliberately generous: a producer that reaches it is malfunctioning,
 * and refusing loudly is better than buffering forever.
 */
const MAX_QUEUED_DURABLE_EVENTS_PER_SESSION = 256;

/**
 * Serialised durable delivery for one session.
 *
 * `tail` never rejects. A failed frame must not make an unrelated later frame
 * inherit its failure, and every caller still observes its own outcome.
 */
interface DurableLane {
  tail: Promise<void>;
  queued: number;
}

export interface PreparedContentBlock {
  readonly block?: HarnessContentBlockV1;
  readonly artifact?: {
    readonly blockKey: string;
    readonly ordinal: number;
    readonly revision: number;
    readonly semanticType: string;
    readonly relation?: string;
    readonly label?: string;
    readonly mediaType: string;
    readonly bytes: Uint8Array;
  };
}

type PreparedArtifact = NonNullable<PreparedContentBlock['artifact']>;

export interface ArtifactContentWriter {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<ContentFinalizedResult>;
  abort(): Promise<ContentFinalizedResult>;
}

export interface ArtifactContentClient {
  open(request: Omit<ContentOpenRequest, 'op'>): Promise<ArtifactContentWriter>;
}

/** One adapter-facing delivery seam that keeps V1 and gated V2 paths explicit. */
export class TranscriptEmitter {
  private readonly durableLanes = new Map<string, DurableLane>();

  constructor(
    private readonly legacy: AdapterEventSink,
    private readonly flow: FlowControlledAdapterEventSink | undefined,
  ) {}

  /**
   * Deliver visible assistant text.
   *
   * A pack hands text over and moves on. Whether the pipe can take it now, and
   * what happens if it cannot, belongs to the host: it owns the pipe, the event
   * sequence, and the session's lifetime, so it is the only layer that can hold
   * a fragment safely and release it when the session ends.
   */
  transient(session: AdapterSession, event: AdapterEvent): void {
    if (session.transcriptProtocol === 'v2') {
      if (!this.flow) throw new Error('V2 transcript sink is unavailable');
      this.flow.tryEmitTransient(session.sessionId, event);
      return;
    }
    this.legacy(session.sessionId, event);
  }

  coalesced(session: AdapterSession, event: AdapterEvent): void {
    if (session.transcriptProtocol === 'v2') {
      if (!this.flow) throw new Error('V2 transcript sink is unavailable');
      this.flow.emitCoalesced(session.sessionId, event);
      return;
    }
    this.legacy(session.sessionId, event);
  }

  /**
   * Deliver one durable transcript event, in call order, exactly once.
   *
   * The outbound pipe admits a single durable frame per session at a time, so two
   * concurrent emits for one session used to make the second fail admission. Every
   * pack forwards some durable events without awaiting, and those rejections were
   * swallowed, which silently dropped transcript items: most visibly the `error`
   * event a pack emits when its vendor process dies, leaving a conversation stuck
   * on "Working" with no explanation.
   *
   * Queueing per session preserves ordering and loses nothing, while an awaiting
   * caller still gets true backpressure because its promise resolves only after
   * its own frame reaches the pipe.
   */
  async durable(session: AdapterSession, event: AdapterEvent): Promise<void> {
    if (session.transcriptProtocol !== 'v2') {
      this.legacy(session.sessionId, event);
      return;
    }
    const flow = this.flow;
    if (!flow) throw new Error('V2 transcript sink is unavailable');
    const sessionId = session.sessionId;
    const lane = this.durableLanes.get(sessionId) ?? { tail: Promise.resolve(), queued: 0 };
    if (lane.queued >= MAX_QUEUED_DURABLE_EVENTS_PER_SESSION) {
      throw new Error('durable transcript delivery is backlogged for this session');
    }
    this.durableLanes.set(sessionId, lane);
    lane.queued += 1;
    const delivered = lane.tail.then(() => flow.emitDurable(sessionId, event));
    lane.tail = delivered.then(() => undefined, () => undefined);
    try {
      await delivered;
    } finally {
      lane.queued -= 1;
      // Only the last frame out clears the lane, and only if no later frame has
      // replaced it, so a long-lived host does not accumulate one entry per session.
      if (lane.queued === 0 && this.durableLanes.get(sessionId) === lane) {
        this.durableLanes.delete(sessionId);
      }
    }
  }
}

export function inlineTextBlock(
  blockKey: string,
  semanticType: string,
  text: string,
  revision: number,
  ordinal = 0,
  label?: string,
): HarnessContentBlockV1 {
  if (Buffer.byteLength(text, 'utf8') > MAX_INLINE_TEXT_BYTES) {
    throw new Error('inline transcript text exceeds the artifact boundary');
  }
  return {
    contentModelVersion: 1,
    blockKey,
    ordinal,
    revision,
    semanticType,
    ...(label ? { label } : {}),
    mediaType: 'text/plain',
    complete: true,
    storage: { kind: 'inline_text', text },
  };
}

export function prepareTextBlock(
  blockKey: string,
  semanticType: string,
  value: string,
  revision: number,
  ordinal = 0,
  label?: string,
  relation?: string,
): PreparedContentBlock {
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.byteLength <= MAX_INLINE_TEXT_BYTES) {
    return { block: inlineTextBlock(blockKey, semanticType, value, revision, ordinal, label) };
  }
  if (!isStoredToolOutput(semanticType, relation)) {
    const preview = truncatedText(bytes, false);
    return {
      block: {
        contentModelVersion: 1,
        blockKey,
        ordinal,
        revision,
        semanticType,
        ...(label ? { label } : {}),
        mediaType: 'text/plain',
        complete: true,
        storage: { kind: 'inline_text', text: preview },
      },
    };
  }
  return {
    block: {
      contentModelVersion: 1,
      blockKey,
      ordinal,
      revision,
      semanticType: `${semanticType}.preview`,
      ...(label ? { label } : {}),
      mediaType: 'text/plain',
      complete: true,
      storage: { kind: 'inline_text', text: truncatedText(bytes, true) },
    },
    artifact: {
      blockKey: `${blockKey}.full`,
      ordinal: ordinal + 10_000,
      revision,
      semanticType,
      ...(relation ? { relation } : {}),
      ...(label ? { label } : {}),
      mediaType: 'text/plain',
      bytes,
    },
  };
}

export function inlineJsonBlock(
  blockKey: string,
  semanticType: string,
  value: unknown,
  revision: number,
  ordinal: number,
  label?: string,
): HarnessContentBlockV1 {
  const encoded = JSON.stringify(value);
  if (Buffer.byteLength(encoded, 'utf8') > MAX_INLINE_JSON_BYTES) {
    throw new Error('inline transcript metadata exceeds the artifact boundary');
  }
  return {
    contentModelVersion: 1,
    blockKey,
    ordinal,
    revision,
    semanticType,
    ...(label ? { label } : {}),
    mediaType: 'application/json',
    complete: true,
    storage: { kind: 'inline_json', value },
  };
}

export function prepareJsonBlock(
  blockKey: string,
  semanticType: string,
  value: unknown,
  revision: number,
  ordinal: number,
  label?: string,
  relation?: string,
): PreparedContentBlock {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error('transcript metadata is not JSON serializable');
  const bytes = Buffer.from(encoded, 'utf8');
  if (bytes.byteLength <= MAX_INLINE_JSON_BYTES) {
    return { block: inlineJsonBlock(blockKey, semanticType, value, revision, ordinal, label) };
  }
  if (!isStoredToolOutput(semanticType, relation)) {
    return {
      block: {
        contentModelVersion: 1,
        blockKey,
        ordinal,
        revision,
        semanticType,
        ...(label ? { label } : {}),
        mediaType: 'text/plain',
        complete: true,
        storage: { kind: 'inline_text', text: truncatedText(bytes, false) },
      },
    };
  }
  return {
    block: {
      contentModelVersion: 1,
      blockKey,
      ordinal,
      revision,
      semanticType: `${semanticType}.preview`,
      ...(label ? { label } : {}),
      mediaType: 'text/plain',
      complete: true,
      storage: { kind: 'inline_text', text: truncatedText(bytes, true) },
    },
    artifact: {
      blockKey: `${blockKey}.full`,
      ordinal: ordinal + 10_000,
      revision,
      semanticType,
      ...(relation ? { relation } : {}),
      ...(label ? { label } : {}),
      mediaType: 'application/json',
      bytes,
    },
  };
}

function isStoredToolOutput(_semanticType: string, relation?: string): boolean {
  return relation === 'tool_output';
}

export function storableToolOutputRelation(toolName: string | null | undefined): 'tool_output' | undefined {
  const normalized = toolName?.replace(/[^a-z]/giu, '').toLowerCase() ?? '';
  return /^(?:read|fileread|notebookread|view|viewimage|imageview)$/u.test(normalized)
    ? undefined
    : 'tool_output';
}

export async function persistPreparedArtifacts(
  content: ArtifactContentClient | undefined,
  session: AdapterSession,
  execTurnId: string | null,
  ownerCanonicalKey: string,
  prepared: readonly PreparedContentBlock[],
): Promise<void> {
  const artifacts = prepared.flatMap((entry) => entry.artifact ? [entry.artifact] : []);
  if (artifacts.length === 0) return;
  if (!content || !execTurnId) {
    throw new Error('artifact-backed transcript content has no durable turn context');
  }
  for (const artifact of artifacts) {
    const writer = await content.open({
      sessionId: session.sessionId,
      bindingGeneration: session.bindingGeneration,
      execTurnId,
      ownerCanonicalKey,
      artifactStreamKey: artifactStreamKey(ownerCanonicalKey, artifact),
      blockKey: artifact.blockKey,
      ordinal: artifact.ordinal,
      contentModelVersion: 1,
      semanticType: artifact.semanticType,
      ...(artifact.label ? { label: artifact.label } : {}),
      revision: artifact.revision,
      mediaType: artifact.mediaType,
      ...(artifact.relation ? { relation: artifact.relation } : {}),
      maximumBytes: artifact.bytes.byteLength,
    });
    try {
      for (let offset = 0; offset < artifact.bytes.byteLength; offset += MAX_CONTENT_CHUNK_BYTES) {
        await writer.write(artifact.bytes.subarray(offset, offset + MAX_CONTENT_CHUNK_BYTES));
      }
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => undefined);
      throw error;
    }
  }
}

export function inlinePreparedBlocks(
  ownerCanonicalKey: string,
  prepared: readonly PreparedContentBlock[],
): HarnessContentBlockV1[] {
  return prepared.flatMap((entry) => {
    const blocks: HarnessContentBlockV1[] = [];
    if (entry.block) blocks.push(entry.block);
    if (entry.artifact) blocks.push(artifactPlaceholderBlock(ownerCanonicalKey, entry.artifact));
    return blocks;
  });
}

function truncatedText(bytes: Uint8Array, stored: boolean): string {
  const omitted = Math.max(0, bytes.byteLength - (TRUNCATED_EDGE_BYTES * 2));
  const notice = stored
    ? `\n\n[${omitted} bytes omitted. Full output path is recorded after storage completes.]\n\n`
    : `\n\n[${omitted} bytes omitted.]\n\n`;
  const noticeBytes = Buffer.byteLength(notice, 'utf8');
  // Native storage replaces the pending sentence with the absolute owned path
  // in the same transaction that links the completed artifact. Reserve enough
  // bytes now so that durable preview always remains within the ledger bound.
  const contentBudget = MAX_INLINE_TEXT_BYTES - noticeBytes - MAX_FULL_OUTPUT_PATH_BYTES;
  const headBytes = Math.min(TRUNCATED_EDGE_BYTES, contentBudget);
  const tailBytes = Math.min(
    TRUNCATED_EDGE_BYTES,
    contentBudget - headBytes,
  );
  const head = Buffer.from(bytes.subarray(0, headBytes)).toString('utf8');
  const tail = Buffer.from(bytes.subarray(bytes.byteLength - tailBytes)).toString('utf8');
  return `${head}${notice}${tail}`;
}

export function artifactPlaceholderBlock(
  ownerCanonicalKey: string,
  artifact: Omit<PreparedArtifact, 'bytes'> & { readonly bytes?: Uint8Array },
): HarnessContentBlockV1 {
  return {
    contentModelVersion: 1,
    blockKey: artifact.blockKey,
    ordinal: artifact.ordinal,
    revision: artifact.revision,
    semanticType: artifact.semanticType,
    ...(artifact.relation ? { relation: artifact.relation } : {}),
    ...(artifact.label ? { label: artifact.label } : {}),
    mediaType: artifact.mediaType,
    complete: false,
    storage: {
      kind: 'artifact',
      artifactStreamKey: artifactStreamKey(ownerCanonicalKey, artifact),
    },
  };
}

function artifactStreamKey(
  ownerCanonicalKey: string,
  artifact: Omit<PreparedArtifact, 'bytes'> & { readonly bytes?: Uint8Array },
): string {
  const identityDigest = createHash('sha256')
    .update(ownerCanonicalKey)
    .update('\0')
    .update(artifact.blockKey)
    .digest('hex');
  const contentDigest = createHash('sha256')
    .update(artifact.bytes ?? new Uint8Array())
    .digest('hex');
  return `item-${identityDigest}-${contentDigest}-r${artifact.revision}`;
}

export function itemUpsert(input: Omit<ItemUpsertEvent, 'kind'>): HarnessEvent {
  return { kind: 'item_upsert', ...input };
}
