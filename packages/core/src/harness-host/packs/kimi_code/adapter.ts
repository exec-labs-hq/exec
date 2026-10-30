/**
 * Kimi Code ACP pack.
 *
 * Each Exec conversation owns one `kimi acp` child process.  Kimi owns its
 * native session and permission semantics; Exec maps only documented ACP facts
 * into the durable Harness Host vocabulary.
 */

import { customAcpMcp } from '../../mcp/customMcpShapes.js';

import * as acp from '@agentclientprotocol/sdk';

import { AdapterError, AdapterStartupCleanupError } from '../../adapter.js';
import {
  type ExecMcpServer,
  acpMcpServers,
  browserPromptPreamble,
} from '../../mcp/execMcpServer.js';
import { execMcpForSession } from '../../mcp/execMcpForSession.js';
import { newEventEpoch } from '../../eventEpoch.js';
import { noteUnknownVendorEvent } from '../../unknownVendorEvent.js';
import type {
  AdapterEvent,
  AdapterEventSink,
  AdapterSession,
  AdapterSessionReady,
  CreateSessionRequest,
  DetectRequest,
  FlowControlledAdapterEventSink,
  HarnessAdapter,
  ResumeSessionRequest,
  TurnDispatchContext,
} from '../../adapter.js';
import type {
  HarnessCommand,
  HarnessConfigurationTarget,
  HarnessEvent,
  HarnessInventoryItem,
  HarnessModel,
} from '../../protocol.js';
import {
  AcpChildProcess,
  AcpClient,
  AcpStartupCleanupError,
  AcpTransportError,
} from '../../transport/acp.js';
import { sessionEnvironmentForChild } from '../../transport/sessionEnvironment.js';
import {
  AcpTranscriptMapper,
  createAcpTranscriptState,
  type AcpTranscriptState,
} from '../acp/transcriptMapper.js';
import { queuePendingPrebindEvent, type PendingPrebindEvent } from '../acp/prebindEvents.js';
import { closeCanvasOwner, ignoreCanvasCloseFailure, isCanvasSession } from '../acp/canvasClosure.js';
import { TranscriptEmitter, type ArtifactContentClient } from '../../transcriptV2.js';
import { KIMI_CODE_CAPABILITIES } from './capabilities.js';
import { KIMI_CODE_ADAPTER_VERSION, KIMI_CODE_HARNESS_ID, KIMI_ACP_COMMAND } from './protocol.js';
import { detectKimiCode, kimiCodeConfigurationTargets, type KimiCodeDetection } from './settings.js';
import { KIMI_CODE_TRANSCRIPT } from './transcript.js';

interface KimiConnection {
  readonly client: Pick<AcpClient, 'newSession' | 'resumeSession' | 'prompt' | 'cancel' | 'close' | 'setConfigOption'>;
  close(): Promise<void>;
}

interface KimiSession extends AdapterSession {
  readonly execMcp: ExecMcpServer | null | undefined;
  nativeSessionId: string | null;
  modelId: string | null;
  connection: KimiConnection | null;
  /** Canvas only: startup lost its client but still owns an unconfirmed physical close. */
  retainedClose?: () => Promise<void>;
  readonly commands: Map<string, HarnessCommand>;
  readonly models: Map<string, HarnessModel>;
  readonly assistantText: Map<string, string>;
  readonly toolLabels: Map<string, string>;
  readonly transcriptState: AcpTranscriptState;
  readonly pendingPermissions: Map<string, PendingPermission>;
  readonly pendingEvents: PendingPrebindEvent[];
  readyForEvents: boolean;
  activeTurnId: string | null;
  activeExecTurnId: string | null;
  eventCounter: number;
  /** Unique per opened session, so counter-numbered ids never repeat across runs. */
  readonly eventEpoch: string;
  prompting: boolean;
  steered: boolean;
  closed: boolean;
  readonly transcriptProtocol: 'v1' | 'v2';
}

interface PendingPermission {
  readonly optionIds: Set<string>;
  readonly resolve: (response: acp.RequestPermissionResponse) => void;
}

export interface KimiCodeAdapterOptions {
  readonly emit: AdapterEventSink;
  readonly emitV2?: FlowControlledAdapterEventSink;
  readonly content?: ArtifactContentClient;
  readonly executablePath?: string;
  readonly detectFn?: (request: DetectRequest) => Promise<KimiCodeDetection>;
  readonly connectionFactory?: (
    request: CreateSessionRequest,
    callbacks: KimiConnectionCallbacks,
  ) => Promise<KimiConnection>;
}

interface KimiConnectionCallbacks {
  readonly onSessionUpdate: (update: acp.SessionNotification) => void | Promise<void>;
  readonly onPermissionRequest: (
    request: acp.RequestPermissionRequest,
  ) => Promise<acp.RequestPermissionResponse>;
  readonly onClosed: () => void;
}

export class KimiCodeAdapter implements HarnessAdapter {
  readonly harnessId = KIMI_CODE_HARNESS_ID;
  readonly adapterVersion = KIMI_CODE_ADAPTER_VERSION;
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;

  private readonly sessions = new Map<string, KimiSession>();
  private readonly transcript: TranscriptEmitter;
  private readonly transcriptMapper: AcpTranscriptMapper;

  constructor(private readonly options: KimiCodeAdapterOptions) {
    this.transcript = new TranscriptEmitter(options.emit, options.emitV2);
    this.transcriptMapper = new AcpTranscriptMapper(
      KIMI_CODE_TRANSCRIPT,
      options.emit,
      options.emitV2,
      options.content,
    );
  }

  async detect(request: DetectRequest): Promise<HarnessInventoryItem> {
    const detection = await (this.options.detectFn ?? detectKimiCode)({
      executablePath: request.executablePath ?? this.options.executablePath,
    });
    const base = {
      harnessId: KIMI_CODE_HARNESS_ID,
      displayName: 'Kimi Code',
      tier: 'A' as const,
      adapterVersion: KIMI_CODE_ADAPTER_VERSION,
      capabilities: KIMI_CODE_CAPABILITIES,
      configuration: kimiCodeConfigurationTargets(detection),
    };
    if (!detection.installed) {
      return {
        ...base,
        detected: false,
        readiness: detection.failure ? 'error' : 'not_installed',
        readinessDetail: detection.failure ?? 'Install Kimi Code to use it in Exec.',
        models: [],
      };
    }
    return {
      ...base,
      detected: true,
      ...(detection.version ? { version: detection.version } : {}),
      readiness: 'ready',
      models: [],
    };
  }

  async create(request: CreateSessionRequest): Promise<AdapterSessionReady> {
    return this.open(request, null);
  }

  async resume(request: ResumeSessionRequest): Promise<AdapterSessionReady> {
    return this.open(request, request.nativeSessionId);
  }

  private async open(
    request: CreateSessionRequest,
    nativeSessionId: string | null,
  ): Promise<AdapterSessionReady> {
    const session: KimiSession = {
      execMcp: execMcpForSession(request, KIMI_CODE_HARNESS_ID),
      sessionId: request.sessionId,
      bindingGeneration: request.bindingGeneration,
      nativeSessionId,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
      connection: null,
      commands: new Map(),
      models: new Map(),
      assistantText: new Map(),
      toolLabels: new Map(),
      transcriptState: createAcpTranscriptState(),
      pendingPermissions: new Map(),
      pendingEvents: [],
      readyForEvents: false,
      activeTurnId: null,
      activeExecTurnId: null,
      eventCounter: 0,
      eventEpoch: newEventEpoch(),
      prompting: false,
      steered: false,
      closed: false,
      transcriptProtocol: request.transcriptProtocol ?? 'v1',
      ...(request.filePolicy ? { filePolicy: request.filePolicy } : {}),
    };
    // Canvas keeps its provisional owner in the adapter map until physical close succeeds.
    const canvas = isCanvasSession(session);
    if (canvas && this.sessions.has(request.sessionId)) {
      throw new AdapterError('invalid_request', 'This coding conversation is already connecting.', true);
    }
    if (canvas) this.sessions.set(session.sessionId, session);
    const callbacks: KimiConnectionCallbacks = {
      onSessionUpdate: (update) => this.onSessionUpdate(session, update),
      onPermissionRequest: (permission) => this.onPermissionRequest(session, permission),
      onClosed: () => this.onClosed(session),
    };

    try {
      const connection = await this.openConnection(request, callbacks, canvas);
      session.connection = connection;
      const configOptions = nativeSessionId === null
        ? await this.createNativeSession(session, request)
        : await this.resumeNativeSession(session, request, nativeSessionId);
      const models = modelsFromConfig(configOptions);
      for (const model of models) session.models.set(model.id, model);
      if (request.modelId) await this.selectModel(session, configOptions, request.modelId);
      session.modelId = request.modelId ?? selectedModelId(configOptions) ?? null;
      // A child can stop while its initial session/configuration RPC is still
      // resolving. Do not return a session that the host can bind but never
      // use. `onClosed` has already released any pending native callbacks.
      if (session.closed) {
        throw new AcpTransportError('Kimi Code stopped while the conversation was starting.');
      }
      this.sessions.set(session.sessionId, session);
      return {
        session,
        capabilities: KIMI_CODE_CAPABILITIES,
        models: [...session.models.values()],
        commands: [],
      };
    } catch (error) {
      if (canvas) {
        session.closed = true;
        if (error instanceof AcpStartupCleanupError) session.retainedClose = error.cleanupClose;
        const cleanup = error instanceof AcpStartupCleanupError
          ? error.cleanupAttempt
          : closeCanvasOwner(session, 'Kimi Code');
        try {
          await cleanup;
        } catch {
          throw new AdapterStartupCleanupError(
            'Exec could not finish closing this Kimi Code conversation.', session, cleanup,
          );
        }
        if (this.sessions.get(session.sessionId) === session) this.sessions.delete(session.sessionId);
      } else {
        await this.closeUnregistered(session);
      }
      throw this.toAdapterError(error, 'Exec could not start a Kimi Code conversation.');
    }
  }

  private async createNativeSession(
    session: KimiSession,
    request: CreateSessionRequest,
  ): Promise<acp.SessionConfigOption[]> {
    const execMcp = session.execMcp;
    const result = await session.connection?.client.newSession({
      cwd: request.worktreePath,
      mcpServers: [...acpMcpServers(execMcp), ...customAcpMcp(request, 'kimi_code')],
    });
    if (!result) throw new AcpTransportError('Kimi Code did not create a conversation.');
    session.nativeSessionId = result.sessionId;
    return result.configOptions ?? [];
  }

  private async resumeNativeSession(
    session: KimiSession,
    request: CreateSessionRequest,
    nativeSessionId: string,
  ): Promise<acp.SessionConfigOption[]> {
    const execMcp = session.execMcp;
    const result = await session.connection?.client.resumeSession({
      sessionId: nativeSessionId,
      cwd: request.worktreePath,
      mcpServers: [...acpMcpServers(execMcp), ...customAcpMcp(request, 'kimi_code')],
    });
    if (!result) throw new AcpTransportError('Kimi Code did not reopen this conversation.');
    return result.configOptions ?? [];
  }

  async send(
    session: AdapterSession,
    exactText: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    await this.startPrompt(this.require(session), exactText, context);
  }

  bound(session: AdapterSession): void {
    // See OpenCode's equivalent path: a structured child can stop between
    // `open` resolving and Harness Host committing the routing entry. Flush
    // the already-queued terminal failure from the returned session instead of
    // dropping it merely because `onClosed` removed the live map entry.
    const bound = this.sessions.get(session.sessionId) ?? session as KimiSession;
    if (bound.readyForEvents) return;
    bound.readyForEvents = true;
    for (const pending of bound.pendingEvents.splice(0)) {
      this.emit(bound, pending.eventId, pending.event, pending.runtime, pending.bindingExit);
    }
  }

  async invokeCommand(
    session: AdapterSession,
    command: HarnessCommand,
    argumentText?: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    const native = bound.commands.get(command.id);
    if (!native || !native.executable) {
      throw new AdapterError('unsupported_capability', 'That Kimi Code command is no longer available.');
    }
    const text = argumentText === undefined || argumentText === ''
      ? native.slash
      : `${native.slash} ${argumentText}`;
    await this.startPrompt(bound, text, context);
  }

  async respond(
    session: AdapterSession,
    nativeRequestId: string,
    response: Record<string, unknown>,
  ): Promise<void> {
    const bound = this.require(session);
    const pending = bound.pendingPermissions.get(nativeRequestId);
    if (!pending) {
      throw new AdapterError('invalid_request', 'That Kimi Code approval is no longer pending.');
    }
    bound.pendingPermissions.delete(nativeRequestId);
    const selected = typeof response.decision === 'string' ? response.decision : null;
    pending.resolve(
      selected && pending.optionIds.has(selected) && response.allow === true
        ? { outcome: { outcome: 'selected', optionId: selected } }
        : { outcome: { outcome: 'cancelled' } },
    );
  }

  async interrupt(session: AdapterSession): Promise<void> {
    const bound = this.require(session);
    if (!bound.nativeSessionId) {
      throw new AdapterError('unknown_session', 'This Kimi Code conversation is not ready yet.', true);
    }
    try {
      await bound.connection?.client.cancel(bound.nativeSessionId);
    } catch (error) {
      throw this.toAdapterError(error, 'Kimi Code could not stop the current task.');
    }
  }

  async close(session: AdapterSession): Promise<void> {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound !== session) return;
    // A Canvas owner stays mapped until physical close succeeds, so a manual retry
    // reaches this same object even when `closed` is already set.
    const canvas = isCanvasSession(bound);
    if (bound.closed && !canvas) return;
    bound.closed = true;
    bound.prompting = false;
    bound.activeTurnId = null;
    bound.activeExecTurnId = null;
    if (!canvas) this.sessions.delete(bound.sessionId);
    this.resolvePendingPermissions(bound);
    if (!canvas) {
      await this.closeUnregistered(bound);
      return;
    }
    await closeCanvasOwner(bound, 'Kimi Code');
    if (this.sessions.get(bound.sessionId) === bound) this.sessions.delete(bound.sessionId);
  }

  async probeConfiguration(targetId: string): Promise<HarnessConfigurationTarget> {
    const detection = await (this.options.detectFn ?? detectKimiCode)({
      executablePath: this.options.executablePath,
    });
    const target = kimiCodeConfigurationTargets(detection).find((candidate) => candidate.id === targetId);
    if (!target) throw new AdapterError('invalid_request', 'That Kimi Code setting is not available.');
    return target;
  }

  private async openConnection(
    request: CreateSessionRequest,
    callbacks: KimiConnectionCallbacks,
    exitRequired: boolean,
  ): Promise<KimiConnection> {
    if (this.options.connectionFactory) return this.options.connectionFactory(request, callbacks);
    const process = new AcpChildProcess({
      command: this.options.executablePath ?? 'kimi',
      args: KIMI_ACP_COMMAND.start,
      cwd: request.worktreePath,
      env: sessionEnvironmentForChild(request.planningEnvironment),
      logTag: KIMI_CODE_HARNESS_ID,
      ...(exitRequired ? { exitRequired: true as const } : {}),
    });
    try {
      const client = await AcpClient.connect({
        stream: process.stream,
        onSessionUpdate: callbacks.onSessionUpdate,
        onPermissionRequest: callbacks.onPermissionRequest,
        onClosed: callbacks.onClosed,
        outputFlowControl: process,
      });
      return {
        client,
        close: async () => {
          client.close();
          await process.close();
        },
      };
    } catch (error) {
      if (!exitRequired) {
        await process.close();
        throw error;
      }
      const attempt = process.close();
      try {
        await attempt;
      } catch {
        throw new AcpStartupCleanupError(
          'Exec could not finish closing this coding conversation.', () => process.close(), attempt,
        );
      }
      throw error;
    }
  }

  private async selectModel(
    session: KimiSession,
    options: readonly acp.SessionConfigOption[],
    selectedModelId: string,
  ): Promise<void> {
    const modelOption = findModelOption(options);
    if (!modelOption || !selectOptions(modelOption).some((option) => option.value === selectedModelId)) {
      throw new AdapterError('invalid_request', 'Choose a Kimi Code model from the Kimi Code model list.');
    }
    await session.connection?.client.setConfigOption({
      sessionId: session.nativeSessionId ?? '',
      configId: modelOption.id,
      value: selectedModelId,
    });
  }

  private async startPrompt(
    session: KimiSession,
    exactText: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    if (session.prompting) {
      throw new AdapterError('invalid_request', 'Kimi Code is still working on the current task.', true);
    }
    if (!session.connection || !session.nativeSessionId) {
      throw new AdapterError('unknown_session', 'This Kimi Code conversation is not ready yet.', true);
    }
    session.prompting = true;
    session.activeExecTurnId = context?.execTurnId ?? null;
    const turnId = this.nextEventId(session, 'turn');
    session.activeTurnId = turnId;
    try {
      await this.emitDurable(session, `${turnId}:started`, {
        kind: 'turn', nativeTurnId: turnId, status: 'started',
      });
    } catch (error) {
      session.prompting = false;
      session.activeTurnId = null;
      session.activeExecTurnId = null;
      throw error;
    }
    this.emit(session, this.nextEventId(session, 'phase-working'), { kind: 'phase_changed', phase: 'working' });
    const text = browserPromptPreamble(exactText, session.execMcp, session.steered);
    session.steered = true;
    void session.connection.client.prompt({
      sessionId: session.nativeSessionId,
      prompt: [{ type: 'text', text }],
    })
      .then((result) => this.finishPrompt(session, result.stopReason))
      .catch((error: unknown) => this.failPrompt(session, error))
      .catch(() => this.close(session).catch(ignoreCanvasCloseFailure(session)));
  }

  private async finishPrompt(session: KimiSession, stopReason: string): Promise<void> {
    if (session.closed) return;
    session.prompting = false;
    const turnId = session.activeTurnId ?? this.nextEventId(session, 'turn');
    const status = stopReason === 'cancelled' ? 'cancelled' : 'completed';
    if (session.transcriptProtocol === 'v2') {
      await this.transcriptMapper.completeMessages(session, session.transcriptState);
    } else {
      this.completeStreamedMessages(session);
    }
    await this.emitDurable(session, `${turnId}:${status}`, {
      kind: 'turn', nativeTurnId: turnId, status,
    });
    session.activeTurnId = null;
    session.activeExecTurnId = null;
    this.emit(session, this.nextEventId(session, 'phase-idle'), { kind: 'phase_changed', phase: 'idle' });
  }

  private async failPrompt(session: KimiSession, error: unknown): Promise<void> {
    if (session.closed) return;
    session.prompting = false;
    const failure = this.toAdapterError(error, 'Kimi Code could not complete that task.');
    const turnId = session.activeTurnId ?? this.nextEventId(session, 'turn');
    // What the agent already said and thought belongs to this turn. Left buffered, it would be
    // saved into the next turn instead.
    if (session.transcriptProtocol === 'v2') {
      await this.transcriptMapper.completeMessages(session, session.transcriptState).catch(() => undefined);
    }
    await this.emitDurable(session, `${turnId}:failed`, {
      kind: 'turn', nativeTurnId: turnId, status: 'failed',
    });
    await this.emitDurable(session, this.nextEventId(session, 'error'), {
      kind: 'error', failure: toFailure(failure),
    });
    session.activeTurnId = null;
    session.activeExecTurnId = null;
    this.emit(session, this.nextEventId(session, 'phase-failed'), { kind: 'phase_changed', phase: 'failed' });
  }

  private async onSessionUpdate(
    session: KimiSession,
    notification: acp.SessionNotification,
  ): Promise<void> {
    if (session.closed) return;
    // Kimi may publish its first command snapshot immediately after responding
    // to `session/new`.  The callback can win that tiny race, before the result
    // has assigned `nativeSessionId`, so accept that first id for this fresh,
    // one-session ACP process.  Every later update must match exactly.
    if (session.nativeSessionId === null) session.nativeSessionId = notification.sessionId;
    if (notification.sessionId !== session.nativeSessionId) return;
    const update = notification.update;
    if (
      session.transcriptProtocol === 'v2' &&
      await this.transcriptMapper.handleUpdate(
        session,
        session.transcriptState,
        update,
        (prefix) => this.nextEventId(session, prefix),
      )
    ) return;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (update.content.type === 'text' && update.messageId) {
          session.assistantText.set(
            update.messageId,
            `${session.assistantText.get(update.messageId) ?? ''}${update.content.text}`,
          );
          this.emit(session, this.nextEventId(session, `delta:${update.messageId}`), {
            kind: 'message_delta', itemId: update.messageId, text: update.content.text,
          });
        }
        return;
      case 'tool_call':
        session.toolLabels.set(update.toolCallId, update.title);
        this.emitToolActivity(session, update.toolCallId, update.title, update.status);
        if (update.status === 'completed' || update.status === 'failed') {
          session.toolLabels.delete(update.toolCallId);
        }
        return;
      case 'tool_call_update': {
        const label = update.title ?? session.toolLabels.get(update.toolCallId) ?? 'Kimi Code tool';
        session.toolLabels.set(update.toolCallId, label);
        this.emitToolActivity(session, update.toolCallId, label, update.status ?? undefined);
        if (update.status === 'completed' || update.status === 'failed') {
          session.toolLabels.delete(update.toolCallId);
        }
        return;
      }
      case 'available_commands_update': {
        const commands = commandsFromAcp(update.availableCommands);
        session.commands.clear();
        for (const command of commands) session.commands.set(command.id, command);
        this.emit(session, this.nextEventId(session, 'commands-changed'), {
          kind: 'commands_changed', commands,
        });
        return;
      }
      case 'config_option_update': {
        const models = modelsFromConfig(update.configOptions);
        session.models.clear();
        for (const model of models) session.models.set(model.id, model);
        this.emit(session, this.nextEventId(session, 'models-changed'), {
          kind: 'models_changed', models,
        });
        return;
      }
      default:
        this.noteUnknownVendorNotification((update as { sessionUpdate?: unknown }).sessionUpdate);
        return;
    }
  }

  private emitToolActivity(
    session: KimiSession,
    itemId: string,
    label: string,
    status: acp.ToolCallStatus | undefined | null,
  ): void {
    const mapped = status === 'completed' ? 'succeeded'
      : status === 'failed' ? 'failed'
        : 'started';
    this.emit(session, this.nextEventId(session, `tool:${itemId}`), {
      kind: 'activity', itemId, label, status: mapped,
    });
  }

  private completeStreamedMessages(session: KimiSession): void {
    for (const [itemId, text] of session.assistantText) {
      this.emit(session, `message:${itemId}:completed`, {
        kind: 'message_completed', itemId, text,
      });
    }
    session.assistantText.clear();
  }

  private async onPermissionRequest(
    session: KimiSession,
    request: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    if (session.closed || request.sessionId !== session.nativeSessionId) {
      return Promise.resolve({ outcome: { outcome: 'cancelled' } });
    }
    const nativeRequestId = request.toolCall.toolCallId;
    if (session.pendingPermissions.has(nativeRequestId)) {
      return Promise.resolve({ outcome: { outcome: 'cancelled' } });
    }
    if (session.transcriptProtocol === 'v2') {
      await this.transcriptMapper.upsertPermissionTool(
        session,
        session.transcriptState,
        request.toolCall,
      );
    }
    const options = request.options.map((option) => ({
      id: option.optionId,
      label: option.name,
      allows: option.kind === 'allow_once' || option.kind === 'allow_always',
    }));
    const response = new Promise<acp.RequestPermissionResponse>((resolve) => {
      session.pendingPermissions.set(nativeRequestId, {
        optionIds: new Set(request.options.map((option) => option.optionId)),
        resolve,
      });
    });
    try {
      await this.emitDurable(session, `approval:${nativeRequestId}`, {
        kind: 'approval_request',
        nativeRequestId,
        title: limitText(request.toolCall.title ?? 'Kimi Code needs approval', 160),
        summary: limitText(request.toolCall.title ?? 'Kimi Code needs approval', 400),
        options,
      });
    } catch (error) {
      const pending = session.pendingPermissions.get(nativeRequestId);
      session.pendingPermissions.delete(nativeRequestId);
      pending?.resolve({ outcome: { outcome: 'cancelled' } });
      throw error;
    }
    this.emit(session, this.nextEventId(session, 'phase-waiting'), { kind: 'phase_changed', phase: 'waiting' });
    return response;
  }

  private onClosed(session: KimiSession): void {
    if (session.closed) return;
    session.closed = true;
    session.prompting = false;
    session.activeExecTurnId = null;
    // A logical connection end keeps a Canvas owner available for physical cleanup.
    if (!isCanvasSession(session)) this.sessions.delete(session.sessionId);
    this.resolvePendingPermissions(session);
    this.emit(session, this.nextEventId(session, 'error'), {
      kind: 'error',
      failure: {
        code: 'native_protocol_error',
        message: 'Kimi Code stopped unexpectedly. Send your task again to restart it.',
        retryable: true,
      },
    }, undefined, 'process_exit');
    this.emit(session, this.nextEventId(session, 'phase-failed'), { kind: 'phase_changed', phase: 'failed' });
  }

  private resolvePendingPermissions(session: KimiSession): void {
    for (const pending of session.pendingPermissions.values()) pending.resolve({ outcome: { outcome: 'cancelled' } });
    session.pendingPermissions.clear();
  }

  private async closeUnregistered(session: KimiSession): Promise<void> {
    const connection = session.connection;
    session.connection = null;
    connection?.client.close();
    await connection?.close();
  }

  private require(session: AdapterSession): KimiSession {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed) {
      throw new AdapterError('unknown_session', 'This conversation is no longer connected to Kimi Code.', true);
    }
    return bound;
  }

  private emit(
    session: KimiSession,
    eventId: string,
    event: HarnessEvent,
    runtime?: AdapterEvent['runtime'],
    bindingExit?: AdapterEvent['bindingExit'],
  ): void {
    if (!session.readyForEvents) {
      queuePendingPrebindEvent(session.pendingEvents, { eventId, event, runtime, bindingExit });
      return;
    }
    const adapterEvent = {
      eventId: `${session.sessionId}:${eventId}`,
      bindingGeneration: session.bindingGeneration,
      ...(runtime ? { runtime } : {}),
      ...(bindingExit ? { bindingExit } : {}),
      event,
    };
    if (session.transcriptProtocol !== 'v2') {
      this.options.emit(session.sessionId, adapterEvent);
      return;
    }
    if (event.kind === 'message_delta') this.transcript.transient(session, adapterEvent);
    else if (['phase_changed', 'commands_changed', 'models_changed', 'usage'].includes(event.kind)) {
      this.transcript.coalesced(session, adapterEvent);
    } else {
      void this.transcript.durable(session, adapterEvent)
        .catch(() => this.close(session).catch(ignoreCanvasCloseFailure(session)));
    }
  }

  private emitDurable(
    session: KimiSession,
    eventId: string,
    event: HarnessEvent,
  ): Promise<void> {
    return this.transcript.durable(session, {
      eventId: `${session.sessionId}:${eventId}`,
      bindingGeneration: session.bindingGeneration,
      event,
    });
  }

  private nextEventId(session: KimiSession, prefix: string): string {
    session.eventCounter += 1;
    return `${prefix}:${session.eventEpoch}:${session.eventCounter}`;
  }

  private noteUnknownVendorNotification(type: unknown): void {
    noteUnknownVendorEvent(this.harnessId, 'vendor_notification', type);
  }

  private toAdapterError(error: unknown, fallback: string): AdapterError {
    if (error instanceof AdapterError) return error;
    if (error instanceof AcpTransportError) return new AdapterError('native_protocol_error', error.message, true);
    if (error instanceof acp.RequestError) {
      return error.code === -32000
        ? new AdapterError('needs_sign_in', 'Sign in to Kimi Code, then try again.', true)
        : new AdapterError('native_protocol_error', fallback, true);
    }
    return new AdapterError('native_protocol_error', fallback, true);
  }
}

function commandsFromAcp(commands: readonly acp.AvailableCommand[]): HarnessCommand[] {
  return commands
    .filter((command) => command.name !== '')
    .map((command) => ({
      id: `kimi_code:${command.name}`,
      slash: command.name.startsWith('/') ? command.name : `/${command.name}`,
      title: command.name.startsWith('/') ? command.name : `/${command.name}`,
      ...(command.description ? { description: command.description } : {}),
      ...(command.input?.hint ? { argumentHint: command.input.hint } : {}),
      executable: true,
    }));
}

function modelsFromConfig(options: readonly acp.SessionConfigOption[]): HarnessModel[] {
  const model = findModelOption(options);
  if (!model) return [];
  return selectOptions(model).map((option) => ({
    id: option.value,
    displayName: option.name,
    isDefault: option.value === model.currentValue,
    ...(option.description ? { description: option.description } : {}),
  }));
}

function selectedModelId(options: readonly acp.SessionConfigOption[]): string | null {
  const model = findModelOption(options);
  return model?.currentValue ?? null;
}

function findModelOption(
  options: readonly acp.SessionConfigOption[],
): Extract<acp.SessionConfigOption, { type: 'select' }> | undefined {
  return options.find(
    (option): option is Extract<acp.SessionConfigOption, { type: 'select' }> =>
      option.type === 'select' && isModelOption(option),
  );
}

function isModelOption(option: acp.SessionConfigOption): boolean {
  return option.category === 'model' || option.id === 'model';
}

function selectOptions(option: Extract<acp.SessionConfigOption, { type: 'select' }>): acp.SessionConfigSelectOption[] {
  return option.options.flatMap((entry) => 'options' in entry ? entry.options : [entry]);
}

function limitText(text: string, maximum: number): string {
  return text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`;
}

function toFailure(error: AdapterError): { code: AdapterError['code']; message: string; retryable: boolean } {
  return { code: error.code, message: error.message, retryable: error.retryable };
}
