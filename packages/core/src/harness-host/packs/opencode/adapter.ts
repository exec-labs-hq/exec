/**
 * OpenCode pack.
 *
 * A conversation owns a supervised, password-protected loopback server. REST
 * accepts exact user text; SSE carries only OpenCode's own structured events.
 */

import { customOpenCodeServers } from '../../mcp/customMcpShapes.js';

import { deliveryClassForEvent } from '../../rateTrace.js';
import { AdapterError, AdapterStartupCleanupError } from '../../adapter.js';
import { newEventEpoch } from '../../eventEpoch.js';
import { toolTitle } from '../../toolTitle.js';
import { noteUnknownVendorEvent } from '../../unknownVendorEvent.js';
import { boundModelCatalog } from '../acp/acpEffortCatalog.js';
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
  OpenCodeServer,
  OpenCodeTransportError,
  OpenCodeStartupCleanupError,
  type OpenCodeCommand,
  type OpenCodeConnection,
  type OpenCodeModelCatalog,
} from '../../transport/opencode.js';
import type { SpawnFn } from '../../transport/childProcessChannel.js';
import { sessionEnvironmentForChild } from '../../transport/sessionEnvironment.js';
import { type ExecMcpServer, browserPromptPreamble } from '../../mcp/execMcpServer.js';
import { execMcpForSession } from '../../mcp/execMcpForSession.js';
import { attachOpenCodeCanvasMcp } from './canvasMcp.js';
import { attachOpenCodeExecMcp } from './execMcp.js';
import { TranscriptEmitter, type ArtifactContentClient } from '../../transcriptV2.js';
import { OPENCODE_CAPABILITIES } from './capabilities.js';
import { OPENCODE_ADAPTER_VERSION, OPENCODE_HARNESS_ID } from './protocol.js';
import { detectOpenCode, openCodeConfigurationTargets, type OpenCodeDetection } from './settings.js';
import {
  createOpenCodeTranscriptState,
  openCodeMessageId,
  OpenCodeTranscriptMapper,
  type OpenCodeTranscriptState,
} from './transcript.js';

interface OpenCodeSession extends AdapterSession {
  nativeSessionId: string | null;
  modelId: string | null;
  connection: OpenCodeConnection | null;
  readonly commands: Map<string, OpenCodeCommand>;
  readonly models: Map<string, HarnessModel>;
  readonly assistantMessageIds: Set<string>;
  readonly assistantText: Map<string, string>;
  readonly transcriptState: OpenCodeTranscriptState;
  readonly pendingEvents: Array<{
    eventId: string;
    event: HarnessEvent;
    runtime?: AdapterEvent['runtime'];
    bindingExit?: AdapterEvent['bindingExit'];
  }>;
  readonly eventAbort: AbortController;
  readyForEvents: boolean;
  activeTurnId: string | null;
  activeExecTurnId: string | null;
  readonly transcriptProtocol: 'v1' | 'v2';
  eventCounter: number;
  /** Unique per opened session, so counter-numbered ids never repeat across runs. */
  readonly eventEpoch: string;
  prompting: boolean;
  /** Set while this adapter's own abort is in flight, so OpenCode's abort echo is not read as a failure. */
  interrupting: boolean;
  steered: boolean;
  /** A private lesson writer: no Exec tools, no browser steering. */
  readonly toolFree: boolean;
  readonly execMcp: ExecMcpServer | null | undefined;
  readonly privateDiagnostics?: true;
  closed: boolean;
}

export interface OpenCodeAdapterOptions {
  readonly emit: AdapterEventSink;
  readonly emitV2?: FlowControlledAdapterEventSink;
  readonly content?: ArtifactContentClient;
  readonly executablePath?: string;
  /** Replaces `child_process.spawn` for the server process. Used by launch tests. */
  readonly spawnFn?: SpawnFn;
  readonly detectFn?: (request: DetectRequest) => Promise<OpenCodeDetection>;
  readonly connectionFactory?: (
    request: CreateSessionRequest,
    onClosed: () => void,
  ) => Promise<OpenCodeConnection>;
}

export class OpenCodeAdapter implements HarnessAdapter {
  readonly harnessId = OPENCODE_HARNESS_ID;
  readonly adapterVersion = OPENCODE_ADAPTER_VERSION;
  readonly supportsToolFreeOutput = true as const;
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;

  private readonly sessions = new Map<string, OpenCodeSession>();
  private readonly transcript: OpenCodeTranscriptMapper;
  private readonly delivery: TranscriptEmitter;

  constructor(private readonly options: OpenCodeAdapterOptions) {
    this.transcript = new OpenCodeTranscriptMapper(options.emit, options.emitV2, options.content);
    this.delivery = new TranscriptEmitter(options.emit, options.emitV2);
  }

  async detect(request: DetectRequest): Promise<HarnessInventoryItem> {
    const detection = await (this.options.detectFn ?? detectOpenCode)({
      executablePath: request.executablePath ?? this.options.executablePath,
    });
    const base = {
      harnessId: OPENCODE_HARNESS_ID,
      displayName: 'OpenCode',
      tier: 'A' as const,
      adapterVersion: OPENCODE_ADAPTER_VERSION,
      capabilities: OPENCODE_CAPABILITIES,
      configuration: openCodeConfigurationTargets(detection),
    };
    if (!detection.installed) {
      return {
        ...base,
        detected: false,
        readiness: detection.failure ? 'error' : 'not_installed',
        readinessDetail: detection.failure ?? 'Install OpenCode to use it in Exec.',
        models: [],
      };
    }
    return { ...base, detected: true, ...(detection.version ? { version: detection.version } : {}), readiness: 'ready', models: [] };
  }

  create(request: CreateSessionRequest): Promise<AdapterSessionReady> {
    return this.open(request, null);
  }
  resume(request: ResumeSessionRequest): Promise<AdapterSessionReady> { return this.open(request, request.nativeSessionId); }

  private async open(request: CreateSessionRequest, resumeId: string | null): Promise<AdapterSessionReady> {
    // OpenCode's native tools and resumed permissions do not enforce this policy.
    // Refuse before starting a server or attaching any Exec tool capability.
    if (request.filePolicy === 'read_only') {
      throw new AdapterError('unsupported_capability', 'OpenCode cannot enforce read-only access. Choose another agent.');
    }
    if (this.sessions.has(request.sessionId)) {
      throw new AdapterError('invalid_request', 'This OpenCode conversation is already connecting or connected.', true);
    }
    const execMcp = execMcpForSession(request, OPENCODE_HARNESS_ID);
    const session: OpenCodeSession = {
      sessionId: request.sessionId,
      bindingGeneration: request.bindingGeneration,
      nativeSessionId: resumeId,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
      connection: null,
      commands: new Map(),
      models: new Map(),
      assistantMessageIds: new Set(),
      assistantText: new Map(),
      transcriptState: createOpenCodeTranscriptState(),
      pendingEvents: [],
      eventAbort: new AbortController(),
      readyForEvents: false,
      activeTurnId: null,
      activeExecTurnId: null,
      transcriptProtocol: request.transcriptProtocol ?? 'v1',
      ...(request.filePolicy ? { filePolicy: request.filePolicy } : {}),
      eventCounter: 0,
      eventEpoch: newEventEpoch(),
      prompting: false,
      interrupting: false,
      steered: false,
      toolFree: request.sessionMode === 'tool_free_output',
      execMcp,
      ...(request.customMcpConfig !== undefined ? { privateDiagnostics: true as const } : {}),
      closed: false,
    };
    this.sessions.set(session.sessionId, session);
    try {
      // Validated before any process starts, so a refused configuration spawns nothing.
      const savedServers = customOpenCodeServers(request);
      const connection = await this.openConnection(request, () => this.onClosed(session), execMcp);
      session.connection = connection;
      if (execMcp?.canvasOnly) await attachOpenCodeCanvasMcp(connection, execMcp);
      else if (execMcp) await attachOpenCodeExecMcp(connection, execMcp);
      // Saved servers keep their credentials out of this process's environment, which every
      // other MCP child would inherit, so each is attached through the private API.
      for (const { name, config } of savedServers) {
        if (!connection.attachMcp) throw new AdapterError('unsupported_capability', 'OpenCode could not connect the configured tools.', true);
        await connection.attachMcp(name, config, 'saved');
      }
      if (resumeId) {
        const resumed = await connection.getSession(resumeId);
        if (resumed.id !== resumeId) throw new OpenCodeTransportError('OpenCode reopened a different conversation.');
      } else {
        const nativeSessionId = (await connection.createSession()).id;
        if (nativeSessionId === '') throw new OpenCodeTransportError('OpenCode did not create a conversation.');
        session.nativeSessionId = nativeSessionId;
      }
      const [commands, modelCatalog] = await Promise.all([connection.listCommands(), connection.listModels()]);
      for (const command of commands) session.commands.set(commandId(command.name), command);
      for (const model of modelsFromProviders(modelCatalog)) session.models.set(model.id, model);
      if (request.modelId && !session.models.has(request.modelId)) {
        throw new AdapterError('invalid_request', 'Choose an OpenCode model from the OpenCode model list.');
      }
      if (session.closed) throw new OpenCodeTransportError('OpenCode stopped while the conversation was starting.');
      void connection.events(session.eventAbort.signal, (event) => this.onEvent(session, event)).catch((error: unknown) => {
        if (!session.closed && !session.eventAbort.signal.aborted) void this.onStreamFailure(session, error);
      });
      return {
        session,
        capabilities: OPENCODE_CAPABILITIES,
        models: boundModelCatalog([...session.models.values()], session.modelId),
        commands: commandsFromOpenCode(commands),
      };
    } catch (error) {
      if (error instanceof OpenCodeStartupCleanupError) {
        session.closed = true;
        session.connection = error.cleanupConnection;
        throw new AdapterStartupCleanupError(
          'Exec could not finish closing this OpenCode conversation.', session, error.cleanupAttempt,
        );
      }
      const cleanupAttempt = this.closeUnregistered(session);
      try {
        await cleanupAttempt;
      } catch {
        throw new AdapterStartupCleanupError(
          'Exec could not finish closing this OpenCode conversation.', session, cleanupAttempt,
        );
      }
      if (request.customMcpConfig !== undefined) throw new AdapterError(
        'native_protocol_error', 'OpenCode could not connect the configured tools. Check their settings and try again.', true,
      );
      throw this.toAdapterError(error, 'Exec could not start an OpenCode conversation.', execMcp);
    }
  }

  bound(session: AdapterSession): void {
    // A server can fail just after `open` returned but before Harness Host has
    // committed its routing entry. The returned object remains authoritative
    // for flushing its queued terminal failure; closing owners stay retained
    // until the exact connection cleanup completes.
    const bound = this.sessions.get(session.sessionId) ?? session as OpenCodeSession;
    if (bound.readyForEvents) return;
    bound.readyForEvents = true;
    for (const pending of bound.pendingEvents.splice(0)) {
      this.emit(bound, pending.eventId, pending.event, pending.runtime, pending.bindingExit);
    }
  }

  async send(
    session: AdapterSession,
    exactText: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    await this.startTurn(bound, context, async (connection, nativeSessionId, execTurnId) => {
      const text = bound.toolFree
        ? exactText
        : browserPromptPreamble(exactText, bound.execMcp, bound.steered);
      bound.steered = true;
      await connection.prompt(nativeSessionId, {
        ...(execTurnId && bound.transcriptProtocol === 'v2' ? { messageID: openCodeMessageId(execTurnId) } : {}),
        parts: [{ type: 'text', text }],
        ...(toOpenCodeModel(bound.modelId) ? { model: toOpenCodeModel(bound.modelId) } : {}),
        // The variant name the model itself advertised, handed straight back.
        ...(context?.effort ? { variant: context.effort } : {}),
      });
    }, 'OpenCode could not accept that task.');
  }

  async invokeCommand(
    session: AdapterSession,
    command: HarnessCommand,
    argumentText?: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    const native = bound.commands.get(command.id);
    if (!native) throw new AdapterError('unsupported_capability', 'That OpenCode command is no longer available.');
    await this.startTurn(bound, context, async (connection, nativeSessionId, execTurnId) => {
      await connection.command(nativeSessionId, {
        ...(execTurnId ? { messageID: openCodeMessageId(execTurnId) } : {}),
        command: native.name,
        arguments: argumentText ?? '',
        ...(bound.modelId ? { model: bound.modelId } : {}),
      });
    }, 'OpenCode could not run that command.');
  }

  async respond(session: AdapterSession, nativeRequestId: string, response: Record<string, unknown>): Promise<void> {
    const bound = this.require(session);
    if (!bound.connection || !bound.nativeSessionId) throw new AdapterError('unknown_session', 'This OpenCode conversation is not ready yet.', true);
    const decision = response.decision === 'always' || response.decision === 'once' ? response.decision : 'reject';
    const nativeResponse = response.allow === true ? decision : 'reject';
    await bound.connection.respondPermission(bound.nativeSessionId, nativeRequestId, { response: nativeResponse });
  }

  async interrupt(session: AdapterSession): Promise<void> {
    const bound = this.require(session);
    if (!bound.connection || !bound.nativeSessionId) throw new AdapterError('unknown_session', 'This OpenCode conversation is not ready yet.', true);
    bound.interrupting = bound.prompting;
    try {
      await bound.connection.abort(bound.nativeSessionId);
    } catch (error) {
      bound.interrupting = false;
      throw this.toAdapterError(error, 'OpenCode could not stop the current task.', bound.execMcp, bound.privateDiagnostics);
    }
  }

  async reconcile(session: AdapterSession, execTurnId: string): Promise<void> {
    const bound = this.require(session);
    if (bound.transcriptProtocol !== 'v2') {
      throw new AdapterError('unsupported_capability', 'This OpenCode conversation uses the legacy transcript.');
    }
    if (!bound.connection || !bound.nativeSessionId) {
      throw new AdapterError('unknown_session', 'This OpenCode conversation is not ready yet.', true);
    }
    const messages = await bound.connection.listMessages(bound.nativeSessionId, 100);
    await this.transcript.projectSnapshot(
      bound,
      bound.transcriptState,
      messages,
      execTurnId,
      true,
    );
  }

  async close(session: AdapterSession): Promise<void> {
    const bound = this.sessions.get(session.sessionId);
    if (!bound) return;
    if (bound !== session) return;
    bound.closed = true;
    await this.closeUnregistered(bound);
  }

  async probeConfiguration(targetId: string): Promise<HarnessConfigurationTarget> {
    const detection = await (this.options.detectFn ?? detectOpenCode)({ executablePath: this.options.executablePath });
    const target = openCodeConfigurationTargets(detection).find((candidate) => candidate.id === targetId);
    if (!target) throw new AdapterError('invalid_request', 'That OpenCode setting is not available.');
    return target;
  }

  private async openConnection(request: CreateSessionRequest, onClosed: () => void,
    execMcp: ExecMcpServer | null | undefined,
  ): Promise<OpenCodeConnection> {
    if (this.options.connectionFactory) return this.options.connectionFactory(request, onClosed);
    // No Exec capability enters this environment: every MCP child would inherit it. Exec's
    // tools are attached to their own child through the private API instead.
    const config = execMcp?.canvasOnly ? undefined : globalThis.process.env.OPENCODE_CONFIG_CONTENT;
    return OpenCodeServer.start({
      command: this.options.executablePath ?? 'opencode',
      cwd: request.worktreePath,
      env: {
        ...sessionEnvironmentForChild(request.planningEnvironment),
        ...(config ? { OPENCODE_CONFIG_CONTENT: config } : {}),
      },
      logTag: OPENCODE_HARNESS_ID,
      ...(request.customMcpConfig !== undefined ? { log: () => undefined } : {}),
      ...(execMcp?.canvasOnly ? { canvasOnly: true as const } : {}),
      ...(this.options.spawnFn ? { spawnFn: this.options.spawnFn } : {}),
      onClosed,
    });
  }

  private async startTurn(
    session: OpenCodeSession,
    context: TurnDispatchContext | undefined,
    dispatch: (
      connection: OpenCodeConnection,
      nativeSessionId: string,
      execTurnId: string | null,
    ) => Promise<void>,
    failureMessage: string,
  ): Promise<void> {
    if (session.prompting) {
      throw new AdapterError('invalid_request', 'OpenCode is still working on the current task.', true);
    }
    if (!session.connection || !session.nativeSessionId) {
      throw new AdapterError('unknown_session', 'This OpenCode conversation is not ready yet.', true);
    }
    if (session.transcriptProtocol === 'v2' && !context?.execTurnId) {
      throw new AdapterError('invalid_request', 'OpenCode needs a durable turn before it can start work.');
    }
    session.prompting = true;
    session.interrupting = false;
    session.activeExecTurnId = context?.execTurnId ?? null;
    session.transcriptState.assistantMessageIds.clear();
    session.transcriptState.reservedTextParts.clear();
    session.transcriptState.toolStatuses.clear();
    const turnId = this.nextEventId(session, 'turn');
    session.activeTurnId = turnId;
    try {
      await this.emitDurable(session, `${turnId}:started`, {
        kind: 'turn', nativeTurnId: turnId, status: 'started',
      });
      this.emit(session, this.nextEventId(session, 'phase-working'), {
        kind: 'phase_changed', phase: 'working',
      });
      await dispatch(session.connection, session.nativeSessionId, session.activeExecTurnId);
    } catch (error) {
      await this.failTurn(session, error);
      throw this.toAdapterError(error, failureMessage, session.execMcp, session.privateDiagnostics);
    }
  }

  private async onEvent(session: OpenCodeSession, raw: unknown): Promise<void> {
    if (session.closed) return;
    const event = unwrapEvent(raw);
    if (!event) {
      this.noteUnknownVendorNotification(undefined, session.execMcp, session.privateDiagnostics);
      return;
    }
    const properties = object(event.properties);
    if (!properties) {
      this.noteUnknownVendorNotification(event.type, session.execMcp, session.privateDiagnostics);
      return;
    }
    switch (event.type) {
      case 'message.updated': {
        const info = object(properties.info);
        if (!info) return;
        if (session.transcriptProtocol === 'v2') {
          this.transcript.observeMessage(session, session.transcriptState, info);
        } else if (info.role === 'assistant' && string(info.id)) {
          session.assistantMessageIds.add(string(info.id)!);
        }
        return;
      }
      case 'message.part.updated': {
        if (session.transcriptProtocol === 'v2') {
          const part = object(properties.part);
          if (part) {
            await this.transcript.handlePart(
              session,
              session.transcriptState,
              part,
              properties.delta,
              (prefix) => this.nextEventId(session, prefix),
            );
          }
        } else {
          this.onPartUpdate(session, properties);
        }
        return;
      }
      case 'message.part.delta': {
        // Only reasoning deltas are mapped here; text keeps its existing handling.
        const handled = session.transcriptProtocol === 'v2' && this.transcript.handlePartDelta(
          session,
          session.transcriptState,
          properties,
          (prefix) => this.nextEventId(session, prefix),
        );
        if (!handled) this.noteUnknownVendorNotification(event.type, session.execMcp, session.privateDiagnostics);
        return;
      }
      // `permission.asked` is what OpenCode 1.18 emits and `permission.updated` is
      // what older servers emit. Missing the first left every approval invisible,
      // so a tool waiting on a person hung until the turn watchdog fired.
      case 'permission.asked':
      case 'permission.updated': {
        if (string(properties.sessionID) !== session.nativeSessionId || !string(properties.id)) return;
        const title = string(properties.title) ?? permissionTitle(properties);
        await this.emitDurable(session, `approval:${string(properties.id)}`, {
          kind: 'approval_request', nativeRequestId: string(properties.id)!, title: limitText(title, 160), summary: limitText(title, 400),
          options: [
            { id: 'once', label: 'Allow once', allows: true },
            { id: 'always', label: 'Always allow this session', allows: true },
            { id: 'reject', label: 'Do not allow', allows: false },
          ],
        });
        this.emit(session, this.nextEventId(session, 'phase-waiting'), { kind: 'phase_changed', phase: 'waiting' });
        return;
      }
      case 'session.status': {
        if (string(properties.sessionID) !== session.nativeSessionId) return;
        const status = object(properties.status);
        if (status?.type === 'busy') this.emit(session, this.nextEventId(session, 'phase-working'), { kind: 'phase_changed', phase: 'working' });
        if (status?.type === 'idle') await this.completeTurn(session);
        return;
      }
      case 'session.idle':
        if (string(properties.sessionID) === session.nativeSessionId) await this.completeTurn(session);
        return;
      case 'session.error':
        if (properties.sessionID === undefined || string(properties.sessionID) === session.nativeSessionId) {
          // Our own abort makes OpenCode report `MessageAbortedError`. The Host
          // settles that turn as interrupted once `interrupt` returns. Reporting
          // it here as a failure made the Host refuse the second terminal, which
          // tore down the server while the abort request was still in flight.
          if (session.interrupting && object(properties.error)?.name === 'MessageAbortedError') {
            session.interrupting = false;
            session.prompting = false;
            session.activeTurnId = null;
            session.activeExecTurnId = null;
            return;
          }
          await this.failTurn(session, undefined);
        }
        return;
      default:
        this.noteUnknownVendorNotification(event.type, session.execMcp, session.privateDiagnostics);
        return;
    }
  }

  private onPartUpdate(session: OpenCodeSession, properties: Record<string, unknown>): void {
    const part = object(properties.part);
    if (!part || string(part.sessionID) !== session.nativeSessionId || !string(part.id)) return;
    if (part.type === 'text' && session.assistantMessageIds.has(string(part.messageID) ?? '')) {
      const itemId = string(part.id)!;
      if (typeof properties.delta === 'string') {
        session.assistantText.set(itemId, `${session.assistantText.get(itemId) ?? ''}${properties.delta}`);
        this.emit(session, this.nextEventId(session, `delta:${itemId}`), { kind: 'message_delta', itemId, text: properties.delta });
      } else if (typeof part.text === 'string') {
        // Newer OpenCode streams text as `message.part.delta` and then sends the
        // finished part here with its whole text. The finished text is the
        // vendor's own record, so it replaces whatever deltas accumulated.
        session.assistantText.set(itemId, part.text);
      }
      return;
    }
    if (part.type !== 'tool') return;
    const state = object(part.state);
    const status = state?.status === 'completed' ? 'succeeded' : state?.status === 'error' ? 'failed' : 'started';
    this.emit(session, this.nextEventId(session, `tool:${string(part.id)}`), {
      kind: 'activity', itemId: string(part.id)!, label: toolTitle({ title: state?.title, toolName: part.tool, fallback: 'OpenCode tool' }), status,
    });
  }

  private async completeTurn(session: OpenCodeSession): Promise<void> {
    if (session.closed || !session.prompting) return;
    const turnId = session.activeTurnId ?? this.nextEventId(session, 'turn');
    if (session.transcriptProtocol === 'v1') {
      for (const [itemId, text] of session.assistantText) {
        this.emit(session, `message:${itemId}:completed`, {
          kind: 'message_completed', itemId, text,
        });
      }
      session.assistantText.clear();
      this.emit(session, `${turnId}:completed`, {
        kind: 'turn', nativeTurnId: turnId, status: 'completed',
      });
      session.prompting = false;
      session.activeTurnId = null;
      session.activeExecTurnId = null;
      this.emit(session, this.nextEventId(session, 'phase-idle'), {
        kind: 'phase_changed', phase: 'idle',
      });
      return;
    }
    if (!session.connection || !session.nativeSessionId || !session.activeExecTurnId) {
      throw new AdapterError('native_protocol_error', 'OpenCode lost the active conversation while finishing.', true);
    }
    const messages = await session.connection.listMessages(session.nativeSessionId, 100);
    await this.transcript.projectSnapshot(
      session,
      session.transcriptState,
      messages,
      session.activeExecTurnId,
      false,
    );
    await this.emitDurable(session, `${turnId}:completed`, {
      kind: 'turn', nativeTurnId: turnId, status: 'completed',
    });
    session.prompting = false;
    session.activeTurnId = null;
    session.activeExecTurnId = null;
    this.emit(session, this.nextEventId(session, 'phase-idle'), { kind: 'phase_changed', phase: 'idle' });
  }

  private async failTurn(
    session: OpenCodeSession,
    error: unknown,
    bindingExit?: AdapterEvent['bindingExit'],
  ): Promise<void> {
    if (session.closed || !session.prompting) return;
    const turnId = session.activeTurnId ?? this.nextEventId(session, 'turn');
    if (session.transcriptProtocol === 'v1') {
      this.emit(session, `${turnId}:failed`, {
        kind: 'turn', nativeTurnId: turnId, status: 'failed',
      });
      this.emit(session, this.nextEventId(session, 'error'), {
        kind: 'error',
        failure: toFailure(this.toAdapterError(error, 'OpenCode could not complete that task.', session.execMcp, session.privateDiagnostics)),
      }, undefined, bindingExit);
      session.prompting = false;
      session.activeTurnId = null;
      session.activeExecTurnId = null;
      this.emit(session, this.nextEventId(session, 'phase-failed'), {
        kind: 'phase_changed', phase: 'failed',
      });
      return;
    }
    await this.emitDurable(session, `${turnId}:failed`, {
      kind: 'turn', nativeTurnId: turnId, status: 'failed',
    });
    await this.emitDurable(session, this.nextEventId(session, 'error'), {
      kind: 'error', failure: toFailure(this.toAdapterError(error, 'OpenCode could not complete that task.', session.execMcp, session.privateDiagnostics)),
    }, undefined, bindingExit);
    session.prompting = false;
    session.activeTurnId = null;
    session.activeExecTurnId = null;
    this.emit(session, this.nextEventId(session, 'phase-failed'), { kind: 'phase_changed', phase: 'failed' });
  }

  private async onStreamFailure(session: OpenCodeSession, error: unknown): Promise<void> {
    if (session.closed) return;
    const wasPrompting = session.prompting;
    if (wasPrompting) {
      try {
        await this.failTurn(session, error, 'stream_error');
      } catch {
        // The stream is already unusable. Closing below is the recovery path.
      }
    }
    if (!wasPrompting) {
      try {
        await this.emitDurable(session, this.nextEventId(session, 'error'), {
          kind: 'error', failure: toFailure(this.toAdapterError(error, 'OpenCode event streaming stopped unexpectedly. Send your task again to restart it.', session.execMcp, session.privateDiagnostics)),
        }, undefined, 'stream_error');
        this.emit(session, this.nextEventId(session, 'phase-failed'), {
          kind: 'phase_changed', phase: 'failed',
        });
      } catch {
        // Delivery itself can be the failure. Session closure below is still
        // mandatory so another task is never accepted without an event path.
      }
    }
    // Without the event stream, accepting another prompt would leave the user
    // with a task that can never reach a terminal state. Fail closed instead.
    session.closed = true;
    session.eventAbort.abort();
    void this.closeUnregistered(session).catch(() => undefined);
  }

  private onClosed(session: OpenCodeSession): void {
    if (session.closed) return;
    session.closed = true;
    session.eventAbort.abort();
    this.emit(session, this.nextEventId(session, 'error'), {
      kind: 'error', failure: { code: 'native_protocol_error', message: 'OpenCode stopped unexpectedly. Send your task again to restart it.', retryable: true },
    }, undefined, 'process_exit');
    this.emit(session, this.nextEventId(session, 'phase-failed'), { kind: 'phase_changed', phase: 'failed' });
  }

  private async closeUnregistered(session: OpenCodeSession): Promise<void> {
    session.closed = true;
    session.eventAbort.abort();
    const connection = session.connection;
    if (session.toolFree && session.nativeSessionId) {
      // A lesson writer's story must not outlive its run in OpenCode's own
      // history. Best effort: the server is shut down right after.
      await connection?.deleteSession(session.nativeSessionId).catch(() => undefined);
    }
    await connection?.close();
    if (session.connection === connection) session.connection = null;
    if (this.sessions.get(session.sessionId) === session) this.sessions.delete(session.sessionId);
  }

  private require(session: AdapterSession): OpenCodeSession {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed) throw new AdapterError('unknown_session', 'This conversation is no longer connected to OpenCode.', true);
    return bound;
  }

  private emit(
    session: OpenCodeSession,
    eventId: string,
    event: HarnessEvent,
    runtime?: AdapterEvent['runtime'],
    bindingExit?: AdapterEvent['bindingExit'],
  ): void {
    if (!session.readyForEvents) {
      session.pendingEvents.push({ eventId, event, runtime, bindingExit });
      return;
    }
    const adapterEvent = {
      eventId: `${session.sessionId}:${eventId}`,
      bindingGeneration: session.bindingGeneration,
      ...(session.activeExecTurnId ? { execTurnId: session.activeExecTurnId } : {}),
      ...(runtime ? { runtime } : {}),
      ...(bindingExit ? { bindingExit } : {}),
      event,
    };
    if (deliveryClassForEvent(event) === 'transient') {
      this.delivery.transient(session, adapterEvent);
      return;
    }
    if (
      event.kind === 'phase_changed'
      || event.kind === 'commands_changed'
      || event.kind === 'models_changed'
      || event.kind === 'usage'
    ) {
      this.delivery.coalesced(session, adapterEvent);
      return;
    }
    void this.delivery.durable(session, adapterEvent).catch((error: unknown) => {
      if (!session.closed) void this.onStreamFailure(session, error);
    });
  }

  private emitDurable(
    session: OpenCodeSession,
    eventId: string,
    event: HarnessEvent,
    runtime?: AdapterEvent['runtime'],
    bindingExit?: AdapterEvent['bindingExit'],
  ): Promise<void> {
    if (!session.readyForEvents) {
      session.pendingEvents.push({ eventId, event, runtime, bindingExit });
      return Promise.resolve();
    }
    return this.delivery.durable(session, {
      eventId: `${session.sessionId}:${eventId}`,
      bindingGeneration: session.bindingGeneration,
      ...(session.activeExecTurnId ? { execTurnId: session.activeExecTurnId } : {}),
      ...(runtime ? { runtime } : {}),
      ...(bindingExit ? { bindingExit } : {}),
      event,
    });
  }

  private nextEventId(session: OpenCodeSession, prefix: string): string {
    session.eventCounter += 1;
    return `${prefix}:${session.eventEpoch}:${session.eventCounter}`;
  }

  private noteUnknownVendorNotification(type: unknown, server?: ExecMcpServer | null, privateDiagnostics = false): void {
    noteUnknownVendorEvent(this.harnessId, 'vendor_notification', server?.canvasOnly || privateDiagnostics ? undefined : type);
  }

  private toAdapterError(error: unknown, fallback: string, server?: ExecMcpServer | null, privateDiagnostics = false): AdapterError {
    if (server?.canvasOnly || privateDiagnostics) {
      return new AdapterError(error instanceof AdapterError ? error.code : 'native_protocol_error', fallback,
        error instanceof AdapterError ? error.retryable : true);
    }
    if (error instanceof AdapterError) return error;
    if (error instanceof OpenCodeTransportError) return new AdapterError('native_protocol_error', error.message, true);
    return new AdapterError('native_protocol_error', fallback, true);
  }
}

function commandsFromOpenCode(commands: readonly OpenCodeCommand[]): HarnessCommand[] {
  return commands.filter((command) => command.name !== '').map((command) => ({
    id: commandId(command.name), slash: command.name.startsWith('/') ? command.name : `/${command.name}`,
    title: command.name.startsWith('/') ? command.name : `/${command.name}`,
    ...(command.description ? { description: command.description } : {}), executable: true,
  }));
}

function commandId(name: string): string { return `opencode:${name}`; }

function modelsFromProviders(catalog: OpenCodeModelCatalog): HarnessModel[] {
  return catalog.providers.flatMap((provider) => Object.entries(provider.models ?? {}).map(([key, model]) => {
    const modelId = model.id ?? key;
    // Variants are OpenCode's effort ladder, already ordered weakest first by
    // the catalog. Read, never inferred: two models from one provider routinely
    // offer different ones.
    const efforts = Object.keys(model.variants ?? {});
    // OpenCode's own resolution, so the rung Exec shows is the rung OpenCode
    // would run with no variant sent: a variant literally named `default` when
    // the model has one, and otherwise the first - which is the weakest. Naming
    // `medium` here instead would quietly buy a stronger rung than OpenCode
    // itself would have chosen, and now that the choice is really sent, quietly
    // pay for it.
    const defaultEffort = efforts.includes('default') ? 'default' : efforts[0];
    return {
      id: `${provider.id}/${modelId}`,
      displayName: model.name ?? modelId,
      isDefault: catalog.defaultModels[provider.id] === modelId,
      ...(efforts.length > 0 ? { efforts: efforts.map((variant) => ({ id: variant })) } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    };
  }));
}

function toOpenCodeModel(modelId: string | null): { providerID: string; modelID: string } | undefined {
  if (!modelId) return undefined;
  const separator = modelId.indexOf('/');
  if (separator <= 0 || separator === modelId.length - 1) return undefined;
  return { providerID: modelId.slice(0, separator), modelID: modelId.slice(separator + 1) };
}

function unwrapEvent(raw: unknown): { type: string; properties: unknown } | undefined {
  const candidate = object(raw);
  if (!candidate) return undefined;
  const event = object(candidate.payload) ?? candidate;
  return typeof event.type === 'string' ? { type: event.type, properties: event.properties } : undefined;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function string(value: unknown): string | undefined { return typeof value === 'string' ? value : undefined; }

/** `permission.asked` carries no title, only what is being asked for and where. */
function permissionTitle(properties: Record<string, unknown>): string {
  const action = string(properties.permission);
  const patterns = Array.isArray(properties.patterns)
    ? properties.patterns.filter((pattern): pattern is string => typeof pattern === 'string')
    : [];
  if (!action) return 'OpenCode needs approval';
  return patterns.length > 0 ? `Allow ${action}: ${patterns.join(', ')}` : `Allow ${action}`;
}

function limitText(text: string, maximum: number): string {
  return text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`;
}

function toFailure(error: AdapterError): { code: AdapterError['code']; message: string; retryable: boolean } {
  return { code: error.code, message: error.message, retryable: error.retryable };
}
