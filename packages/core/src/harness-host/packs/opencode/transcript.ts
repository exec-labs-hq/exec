import { createHash } from 'node:crypto';

import type {
  AdapterEvent,
  AdapterEventSink,
  AdapterSession,
  FlowControlledAdapterEventSink,
} from '../../adapter.js';
import type { HarnessEvent } from '../../protocol.js';
import {
  inlinePreparedBlocks,
  itemUpsert,
  persistPreparedArtifacts,
  prepareJsonBlock,
  prepareTextBlock,
  storableToolOutputRelation,
  TranscriptEmitter,
  type ArtifactContentClient,
  type PreparedContentBlock,
} from '../../transcriptV2.js';
import { REASONING_SEMANTIC_TYPE, reasoningUpsert } from '../../reasoning.js';
import { toolTitle } from '../../toolTitle.js';
import type { OpenCodeMessage } from '../../transport/opencode.js';

export interface OpenCodeTranscriptSession extends AdapterSession {
  readonly transcriptProtocol: 'v1' | 'v2';
  activeExecTurnId: string | null;
}

export interface OpenCodeTranscriptState {
  readonly assistantMessageIds: Set<string>;
  readonly reservedTextParts: Set<string>;
  readonly toolStatuses: Map<string, string>;
}

export function createOpenCodeTranscriptState(): OpenCodeTranscriptState {
  return {
    assistantMessageIds: new Set(),
    reservedTextParts: new Set(),
    toolStatuses: new Map(),
  };
}

/** Stable OpenCode user-message identity derived only from the durable Exec turn. */
export function openCodeMessageId(execTurnId: string): string {
  const digest = createHash('sha256').update(execTurnId).digest('hex');
  return `msg_exec_${digest.slice(0, 32)}`;
}

/**
 * OpenCode-specific normalization over the shared V2 item, block, artifact,
 * and flow-control primitives. REST is authoritative; SSE reserves chronology
 * and supplies live state without becoming a second source of truth.
 */
export class OpenCodeTranscriptMapper {
  private readonly transcript: TranscriptEmitter;

  constructor(
    emit: AdapterEventSink,
    emitV2?: FlowControlledAdapterEventSink,
    private readonly content?: ArtifactContentClient,
  ) {
    this.transcript = new TranscriptEmitter(emit, emitV2);
  }

  observeMessage(
    session: OpenCodeTranscriptSession,
    state: OpenCodeTranscriptState,
    info: Record<string, unknown>,
  ): void {
    const id = string(info.id);
    if (
      id
      && info.role === 'assistant'
      && session.activeExecTurnId
      && string(info.parentID) === openCodeMessageId(session.activeExecTurnId)
    ) {
      state.assistantMessageIds.add(id);
    }
  }

  async handlePart(
    session: OpenCodeTranscriptSession,
    state: OpenCodeTranscriptState,
    part: Record<string, unknown>,
    delta: unknown,
    nextEventId: (prefix: string) => string,
  ): Promise<boolean> {
    const partId = string(part.id);
    const messageId = string(part.messageID);
    if (
      !partId
      || !messageId
      || string(part.sessionID) !== session.nativeSessionId
      || !state.assistantMessageIds.has(messageId)
    ) return false;

    if (part.type === 'text') {
      const canonicalKey = textCanonicalKey(messageId, partId);
      if (!state.reservedTextParts.has(canonicalKey)) {
        state.reservedTextParts.add(canonicalKey);
        await this.durable(session, `upsert:${canonicalKey}:0`, itemUpsert({
          canonicalKey,
          nativeItemId: partId,
          revision: 0,
          semanticType: 'assistant.message',
          normalizedStatus: 'working',
          blocks: [],
        }), session.activeExecTurnId ?? undefined);
      }
      if (typeof delta === 'string' && delta !== '') {
        this.transcript.transient(session, adapterEvent(
          session,
          nextEventId(`delta:${partId}`),
          { kind: 'message_delta', itemId: partId, text: delta },
          session.activeExecTurnId ?? undefined,
        ));
      }
      return true;
    }

    // Reserved like text so saved reasoning keeps its place in the turn. The reservation also
    // marks the part as reasoning, which is how a later `message.part.delta` is recognised.
    if (part.type === 'reasoning') {
      const canonicalKey = reasoningCanonicalKey(messageId, partId);
      if (!state.reservedTextParts.has(canonicalKey)) {
        state.reservedTextParts.add(canonicalKey);
        await this.durable(session, `upsert:${canonicalKey}:0`, itemUpsert({
          canonicalKey,
          nativeItemId: partId,
          revision: 0,
          semanticType: REASONING_SEMANTIC_TYPE,
          normalizedStatus: 'working',
          blocks: [],
        }), session.activeExecTurnId ?? undefined);
      }
      if (typeof delta === 'string' && delta !== '') this.reasoningDelta(session, partId, delta, nextEventId);
      return true;
    }

    if (part.type === 'tool') {
      const status = toolNativeStatus(part);
      const canonicalKey = toolCanonicalKey(part);
      if (!canonicalKey || state.toolStatuses.get(canonicalKey) === status) return true;
      state.toolStatuses.set(canonicalKey, status);
      await this.projectTool(session, part, false);
      return true;
    }
    return false;
  }

  /**
   * Live reasoning from OpenCode 1.18's `message.part.delta`, which names only its part. A delta
   * for a part reserved as reasoning is reasoning; anything else is left to the caller.
   */
  handlePartDelta(
    session: OpenCodeTranscriptSession,
    state: OpenCodeTranscriptState,
    properties: Record<string, unknown>,
    nextEventId: (prefix: string) => string,
  ): boolean {
    const messageId = string(properties.messageID);
    const partId = string(properties.partID);
    if (
      !messageId
      || !partId
      || string(properties.sessionID) !== session.nativeSessionId
      || properties.field !== 'text'
      || typeof properties.delta !== 'string'
      || !state.reservedTextParts.has(reasoningCanonicalKey(messageId, partId))
    ) return false;
    if (properties.delta !== '') this.reasoningDelta(session, partId, properties.delta, nextEventId);
    return true;
  }

  async projectSnapshot(
    session: OpenCodeTranscriptSession,
    state: OpenCodeTranscriptState,
    messages: readonly OpenCodeMessage[],
    execTurnId: string,
    recovered: boolean,
  ): Promise<number> {
    const nativeUserMessageId = openCodeMessageId(execTurnId);
    let matched = 0;
    for (const message of messages) {
      const info = object(message.info);
      if (
        !info
        || info.role !== 'assistant'
        || string(info.parentID) !== nativeUserMessageId
        || !string(info.id)
      ) continue;
      matched += 1;
      const messageId = string(info.id)!;
      state.assistantMessageIds.add(messageId);
      for (const rawPart of message.parts) {
        const part = object(rawPart);
        if (!part || string(part.sessionID) !== session.nativeSessionId || !string(part.id)) continue;
        await this.projectSnapshotPart(session, state, messageId, part, execTurnId, recovered);
      }
    }
    return matched;
  }

  private async projectSnapshotPart(
    session: OpenCodeTranscriptSession,
    state: OpenCodeTranscriptState,
    messageId: string,
    part: Record<string, unknown>,
    execTurnId: string,
    recovered: boolean,
  ): Promise<void> {
    const partId = string(part.id)!;
    if (part.type === 'text') {
      const text = string(part.text) ?? '';
      const canonicalKey = textCanonicalKey(messageId, partId);
      const prepared = [prepareTextBlock('text', 'assistant.text', text, 1)];
      await this.durable(session, `upsert:${canonicalKey}:1`, itemUpsert({
        canonicalKey,
        nativeItemId: partId,
        revision: 1,
        semanticType: 'assistant.message',
        normalizedStatus: 'succeeded',
        blocks: inlinePreparedBlocks(canonicalKey, prepared),
        ...(recovered ? { recovered: true } : {}),
      }), execTurnId);
      await persistPreparedArtifacts(this.content, session, execTurnId, canonicalKey, prepared);
      state.reservedTextParts.add(canonicalKey);
      return;
    }
    if (part.type === 'tool') {
      await this.projectTool(session, part, recovered, execTurnId);
      const canonicalKey = toolCanonicalKey(part);
      if (canonicalKey) state.toolStatuses.set(canonicalKey, toolNativeStatus(part));
      return;
    }
    if (part.type === 'reasoning') {
      const canonicalKey = reasoningCanonicalKey(messageId, partId);
      const upsert = reasoningUpsert({
        canonicalKey, nativeItemId: partId, text: string(part.text) ?? '', ...(recovered ? { recovered } : {}),
      });
      if (upsert) await this.durable(session, `upsert:${canonicalKey}:1`, upsert, execTurnId);
      else if (state.reservedTextParts.has(canonicalKey)) {
        // Nothing to show (empty or withheld), but the reservation must not stay "working" forever.
        await this.durable(session, `upsert:${canonicalKey}:1`, itemUpsert({
          canonicalKey,
          nativeItemId: partId,
          revision: 1,
          semanticType: REASONING_SEMANTIC_TYPE,
          normalizedStatus: 'succeeded',
          blocks: [],
        }), execTurnId);
      }
      state.reservedTextParts.add(canonicalKey);
      return;
    }
    if (isInternalPart(part.type)) return;

    const canonicalKey = `message/${messageId}/part/${partId}`;
    const prepared = [prepareJsonBlock(
      'content',
      `opencode.part.${string(part.type) ?? 'unknown'}`,
      part,
      1,
      0,
      partLabel(part),
      part.type === 'patch' ? 'patch' : 'output',
    )];
    await this.durable(session, `upsert:${canonicalKey}:1`, itemUpsert({
      canonicalKey,
      nativeItemId: partId,
      revision: 1,
      semanticType: part.type === 'patch' ? 'file.change' : 'opencode.content',
      title: partLabel(part),
      normalizedStatus: part.type === 'retry' ? 'failed' : 'succeeded',
      blocks: inlinePreparedBlocks(canonicalKey, prepared),
      ...(recovered ? { recovered: true } : {}),
    }), execTurnId);
    await persistPreparedArtifacts(this.content, session, execTurnId, canonicalKey, prepared);
  }

  private async projectTool(
    session: OpenCodeTranscriptSession,
    part: Record<string, unknown>,
    recovered: boolean,
    execTurnId = session.activeExecTurnId,
  ): Promise<void> {
    const canonicalKey = toolCanonicalKey(part);
    const callId = string(part.callID);
    if (!canonicalKey || !callId) return;
    const state = object(part.state) ?? {};
    const revision = toolRevision(state.status);
    const prepared = prepareToolBlocks(state, revision, string(part.tool));
    await this.durable(session, `upsert:${canonicalKey}:${revision}`, itemUpsert({
      canonicalKey,
      nativeItemId: callId,
      revision,
      semanticType: 'tool.call',
      title: toolTitle({ title: state.title, toolName: part.tool, fallback: 'OpenCode tool' }),
      normalizedStatus: normalizeToolStatus(state.status),
      ...(string(state.status) ? { nativeStatus: string(state.status) } : {}),
      blocks: inlinePreparedBlocks(canonicalKey, prepared),
      ...(recovered ? { recovered: true } : {}),
    }), execTurnId ?? undefined);
    await persistPreparedArtifacts(this.content, session, execTurnId, canonicalKey, prepared);
  }

  private reasoningDelta(
    session: OpenCodeTranscriptSession,
    partId: string,
    text: string,
    nextEventId: (prefix: string) => string,
  ): void {
    this.transcript.transient(session, adapterEvent(
      session,
      nextEventId(`reasoning:${partId}`),
      { kind: 'reasoning_delta', itemId: partId, text },
      session.activeExecTurnId ?? undefined,
    ));
  }

  private durable(
    session: OpenCodeTranscriptSession,
    eventId: string,
    event: HarnessEvent,
    execTurnId?: string,
  ): Promise<void> {
    return this.transcript.durable(session, adapterEvent(session, eventId, event, execTurnId));
  }
}

function adapterEvent(
  session: OpenCodeTranscriptSession,
  eventId: string,
  event: HarnessEvent,
  execTurnId?: string,
): AdapterEvent {
  return {
    eventId: `${session.sessionId}:${eventId}`,
    bindingGeneration: session.bindingGeneration,
    ...(execTurnId ? { execTurnId } : {}),
    event,
  };
}

function prepareToolBlocks(
  state: Record<string, unknown>,
  revision: number,
  toolName?: string,
): PreparedContentBlock[] {
  const prepared: PreparedContentBlock[] = [];
  if (Object.hasOwn(state, 'input') && state.input !== undefined) {
    prepared.push(prepareJsonBlock(
      'input', 'tool.input', state.input, revision, 0, 'Input', 'input',
    ));
  }
  if (typeof state.output === 'string') {
    prepared.push(prepareTextBlock(
      'output', 'tool.output', state.output, revision, 1, 'Output', storableToolOutputRelation(toolName),
    ));
  }
  if (typeof state.error === 'string') {
    prepared.push(prepareTextBlock(
      'error', 'tool.error', state.error, revision, 2, 'Error', 'error',
    ));
  }
  if (state.metadata !== undefined) {
    prepared.push(prepareJsonBlock(
      'metadata', 'tool.metadata', state.metadata, revision, 3, 'Metadata', 'metadata',
    ));
  }
  if (Array.isArray(state.attachments) && state.attachments.length > 0) {
    prepared.push(prepareJsonBlock(
      'attachments', 'tool.attachments', state.attachments, revision, 4, 'Attachments', 'attachment',
    ));
  }
  return prepared;
}

function textCanonicalKey(messageId: string, partId: string): string {
  return `message/${messageId}/part/${partId}`;
}

function reasoningCanonicalKey(messageId: string, partId: string): string {
  return `message/${messageId}/reasoning/${partId}`;
}

function toolCanonicalKey(part: Record<string, unknown>): string | undefined {
  const callId = string(part.callID);
  return callId ? `tool/${callId}` : undefined;
}

function toolNativeStatus(part: Record<string, unknown>): string {
  return string(object(part.state)?.status) ?? 'unknown';
}

function toolRevision(status: unknown): number {
  if (status === 'pending') return 0;
  if (status === 'running') return 1;
  if (status === 'completed' || status === 'error') return 2;
  return 0;
}

function normalizeToolStatus(
  status: unknown,
): 'working' | 'succeeded' | 'failed' | 'unknown' {
  if (status === 'completed') return 'succeeded';
  if (status === 'error') return 'failed';
  if (status === 'pending' || status === 'running') return 'working';
  return 'unknown';
}

function isInternalPart(type: unknown): boolean {
  return type === 'snapshot'
    || type === 'step-start'
    || type === 'step-finish';
}

function partLabel(part: Record<string, unknown>): string {
  if (part.type === 'patch') return 'File changes';
  if (part.type === 'file') return string(part.filename) ?? 'File';
  if (part.type === 'retry') return 'Retry';
  if (part.type === 'agent') return string(part.name) ?? 'Agent';
  return `OpenCode ${string(part.type) ?? 'content'}`;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
