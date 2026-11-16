/**
 * Shared ACP session state and streaming notification mapping.
 */

import type * as acp from '@agentclientprotocol/sdk';

import type { AdapterEvent, AdapterEventSink, AdapterSession } from '../../adapter.js';
import type { ExecMcpServer } from '../../mcp/execMcpServer.js';
import type { HarnessCommand, HarnessEvent, HarnessModel } from '../../protocol.js';
import type { TranscriptEmitter } from '../../transcriptV2.js';
import { noteUnknownVendorEvent } from '../../unknownVendorEvent.js';
import { extractAcpCatalog } from './acpConfigCatalog.js';
import type { AcpReadOnlyContext } from './acpReadOnly.js';
import { resolveAcpCatalogModels } from './acpModelCatalog.js';
import { commandsFromAcp, type AcpDialect } from './acpDialect.js';
import type { PendingAcpInteraction } from './acpPermissions.js';
import type { AcpConnection } from './acpSessionSetup.js';
import { ignoreCanvasCloseFailure } from './canvasClosure.js';
import { queuePendingPrebindEvent, type PendingPrebindEvent } from './prebindEvents.js';
import { thoughtItemId } from './thoughts.js';
import type { AcpTranscriptMapper, AcpTranscriptState } from './transcriptMapper.js';

export interface AcpPackSession extends AdapterSession {
  readonly execMcp: ExecMcpServer | null | undefined;
  nativeSessionId: string | null;
  modelId: string | null;
  thoughtConfigId: string | null;
  currentEffort: string | null;
  connection: AcpConnection | null;
  launchArgs?: readonly string[];
  applySessionEffort?: (effort: string) => Promise<void>;
  recoverPromptConnection?: (error: unknown) => Promise<boolean>;
  turnOutputObserved?: boolean;
  retainedClose?: () => Promise<void>;
  readonly commands: Map<string, HarnessCommand>;
  lastCommandsSignature?: string;
  readonly models: Map<string, HarnessModel>;
  readonly assistantText: Map<string, string>;
  readonly toolLabels: Map<string, string>;
  readonly transcriptState: AcpTranscriptState;
  readonly pendingPermissions: Map<string, PendingAcpInteraction>;
  readonly pendingEvents: PendingPrebindEvent[];
  readyForEvents: boolean;
  activeTurnId: string | null;
  activeExecTurnId: string | null;
  activeTurnSettled: boolean;
  eventCounter: number;
  readonly eventEpoch: string;
  prompting: boolean;
  steered: boolean;
  closed: boolean;
  readonly transcriptProtocol: 'v1' | 'v2';
  readonly toolFree: boolean;
  readonly readOnly?: boolean;
  readOnlyContext?: AcpReadOnlyContext;
  syntheticTurnError?: string | null;
  replayingHistory?: boolean;
  connectionGeneration?: number;
  currentModeId?: string;
}

export interface AcpEventRuntimeContext {
  readonly harnessId: string;
  readonly displayName: string;
  readonly toolFallbackLabel: string;
  readonly dialect: AcpDialect;
  readonly emitLegacy: AdapterEventSink;
  readonly transcript: TranscriptEmitter;
  readonly transcriptMapper: AcpTranscriptMapper;
  readonly closeSession: (session: AcpPackSession) => Promise<void>;
}

export async function handleAcpSessionUpdate(
  ctx: AcpEventRuntimeContext,
  session: AcpPackSession,
  notification: acp.SessionNotification,
): Promise<void> {
  if (session.closed) return;
  if (session.nativeSessionId === null) session.nativeSessionId = notification.sessionId;
  if (notification.sessionId !== session.nativeSessionId) return;

  const rawUpdate = notification.update;
  if (session.replayingHistory && [
    'agent_message_chunk', 'user_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update',
  ].includes(rawUpdate.sessionUpdate)) return;
  let update = (
    (rawUpdate.sessionUpdate === 'tool_call' || rawUpdate.sessionUpdate === 'tool_call_update')
    && ctx.dialect.normalizeToolUpdate
  )
    ? ({
      ...rawUpdate,
      ...ctx.dialect.normalizeToolUpdate(rawUpdate),
      sessionUpdate: rawUpdate.sessionUpdate,
    } as typeof rawUpdate)
    : rawUpdate;

  if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
    const itemId = update.messageId ?? `turn-${session.activeExecTurnId ?? session.activeTurnId ?? 'unbound'}`;
    const hasPrior = session.transcriptProtocol === 'v2'
      ? Boolean(session.transcriptState.messages.get(itemId)?.text)
      : Boolean(session.assistantText.get(itemId));
    if (!hasPrior && ctx.dialect.extractSyntheticTurnError) {
      const syntheticErr = ctx.dialect.extractSyntheticTurnError(update.content.text);
      if (syntheticErr !== null) {
        session.syntheticTurnError = syntheticErr;
        return;
      }
    }
    if (ctx.dialect.filterTextChunk) {
      const filtered = ctx.dialect.filterTextChunk(update.content.text, hasPrior);
      if (filtered === null) return;
      if (filtered !== update.content.text) {
        update = { ...update, content: { ...update.content, text: filtered } };
      }
    }
  }

  if (
    update.sessionUpdate === 'agent_message_chunk'
    || update.sessionUpdate === 'agent_thought_chunk'
    || update.sessionUpdate === 'tool_call'
    || update.sessionUpdate === 'tool_call_update'
  ) {
    session.turnOutputObserved = true;
  }

  if (
    session.transcriptProtocol === 'v2'
    && await ctx.transcriptMapper.handleUpdate(
      session,
      session.transcriptState,
      update,
      (prefix) => nextAcpEventId(session, prefix),
    )
  ) {
    return;
  }

  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
      if (update.content.type === 'text') {
        const itemId = update.messageId ?? `turn-${session.activeExecTurnId ?? session.activeTurnId ?? 'unbound'}`;
        session.assistantText.set(
          itemId,
          `${session.assistantText.get(itemId) ?? ''}${update.content.text}`,
        );
        emitAcpSessionEvent(ctx, session, nextAcpEventId(session, `delta:${itemId}`), {
          kind: 'message_delta',
          itemId,
          text: update.content.text,
        });
      }
      return;
    case 'agent_thought_chunk':
      if (update.content.type === 'text' && update.content.text !== '') {
        const itemId = thoughtItemId(session.transcriptState, update.messageId, session.activeExecTurnId);
        emitAcpSessionEvent(ctx, session, nextAcpEventId(session, `thought:${itemId}`), {
          kind: 'reasoning_delta',
          itemId,
          text: update.content.text,
        });
      }
      return;
    case 'tool_call':
      session.toolLabels.set(update.toolCallId, update.title);
      emitToolActivity(ctx, session, update.toolCallId, update.title, update.status);
      if (update.status === 'completed' || update.status === 'failed') {
        session.toolLabels.delete(update.toolCallId);
      }
      return;
    case 'tool_call_update': {
      const label = update.title ?? session.toolLabels.get(update.toolCallId) ?? ctx.toolFallbackLabel;
      session.toolLabels.set(update.toolCallId, label);
      emitToolActivity(ctx, session, update.toolCallId, label, update.status ?? undefined);
      if (update.status === 'completed' || update.status === 'failed') {
        session.toolLabels.delete(update.toolCallId);
      }
      return;
    }
    case 'current_mode_update':
      session.currentModeId = update.currentModeId;
      return;
    case 'available_commands_update': {
      const commands = commandsFromAcp(ctx.harnessId, update.availableCommands, ctx.dialect.withheldCommands);
      const signature = JSON.stringify(commands);
      if (session.lastCommandsSignature === signature) return;
      session.lastCommandsSignature = signature;
      session.commands.clear();
      for (const command of commands) session.commands.set(command.id, command);
      emitAcpSessionEvent(ctx, session, nextAcpEventId(session, 'commands-changed'), {
        kind: 'commands_changed',
        commands,
      });
      return;
    }
    case 'config_option_update': {
      const catalog = extractAcpCatalog({ configOptions: update.configOptions, initModels: [] });
      if (catalog.thoughtConfigId) session.thoughtConfigId = catalog.thoughtConfigId;
      if (catalog.currentEffort) session.currentEffort = catalog.currentEffort;
      const nextModels = await resolveAcpCatalogModels(ctx.dialect, catalog, {
        selectedModelId: session.modelId,
        hasLaunchEffortSetter: Boolean(session.connection?.setEffort || ctx.dialect.resolveLaunchArgs),
        supplement: true,
      });
      if (nextModels.length > 0) {
        session.models.clear();
        for (const model of nextModels) session.models.set(model.id, model);
        emitAcpSessionEvent(ctx, session, nextAcpEventId(session, 'models-changed'), {
          kind: 'models_changed',
          models: nextModels,
        });
      }
      return;
    }
    default: {
      const unknownUpdate: Record<string, unknown> = update;
      noteUnknownVendorEvent(ctx.harnessId, 'vendor_notification', unknownUpdate.sessionUpdate);
      return;
    }
  }
}

export function emitAcpSessionEvent(
  ctx: AcpEventRuntimeContext,
  session: AcpPackSession,
  eventId: string,
  event: HarnessEvent,
  runtime?: AdapterEvent['runtime'],
  bindingExit?: AdapterEvent['bindingExit'],
): void {
  if (!session.readyForEvents) {
    queuePendingPrebindEvent(session.pendingEvents, { eventId, event, runtime, bindingExit });
    return;
  }
  const adapterEvent: AdapterEvent = {
    eventId: `${session.sessionId}:${eventId}`,
    bindingGeneration: session.bindingGeneration,
    ...(runtime ? { runtime } : {}),
    ...(bindingExit ? { bindingExit } : {}),
    event,
  };
  if (session.transcriptProtocol !== 'v2') {
    ctx.emitLegacy(session.sessionId, adapterEvent);
    return;
  }
  if (event.kind === 'message_delta' || event.kind === 'reasoning_delta') {
    ctx.transcript.transient(session, adapterEvent);
  } else if (['phase_changed', 'commands_changed', 'models_changed', 'usage'].includes(event.kind)) {
    ctx.transcript.coalesced(session, adapterEvent);
  } else {
    void ctx.transcript.durable(session, adapterEvent)
      .catch(() => ctx.closeSession(session).catch(ignoreCanvasCloseFailure(session)));
  }
}

export function emitAcpDurableEvent(
  ctx: AcpEventRuntimeContext,
  session: AcpPackSession,
  eventId: string,
  event: HarnessEvent,
): Promise<void> {
  return ctx.transcript.durable(session, {
    eventId: `${session.sessionId}:${eventId}`,
    bindingGeneration: session.bindingGeneration,
    event,
  });
}

export function nextAcpEventId(
  session: { eventCounter: number; readonly eventEpoch: string },
  prefix: string,
): string {
  session.eventCounter += 1;
  return `${prefix}:${session.eventEpoch}:${session.eventCounter}`;
}

function emitToolActivity(
  ctx: AcpEventRuntimeContext,
  session: AcpPackSession,
  itemId: string,
  label: string,
  status: acp.ToolCallStatus | undefined | null,
): void {
  const mapped = status === 'completed' ? 'succeeded' : status === 'failed' ? 'failed' : 'started';
  emitAcpSessionEvent(ctx, session, nextAcpEventId(session, `tool:${itemId}`), {
    kind: 'activity',
    itemId,
    label,
    status: mapped,
  });
}
