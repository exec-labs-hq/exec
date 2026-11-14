/**
 * Pi RPC pack.
 *
 * One persistent `pi --mode rpc` process serves one Exec conversation. Pi owns
 * the native session file and its provider configuration; Exec owns only the
 * durable binding to that file and the presentation-safe event stream.
 */

import { AdapterError, AdapterStartupCleanupError } from '../../adapter.js';
import { newEventEpoch } from '../../eventEpoch.js';
import { noteUnknownVendorEvent } from '../../unknownVendorEvent.js';
import { randomUUID } from 'node:crypto';
import type {
  AdapterEvent,
  AdapterEventSink,
  AdapterSession,
  AdapterSessionReady,
  CreateSessionRequest,
  DetectRequest,
  HarnessAdapter,
  FlowControlledAdapterEventSink,
  InjectOptions,
  InjectOutcome,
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
import { ChildProcessChannel, type SpawnFn } from '../../transport/childProcessChannel.js';
import {
  JsonlRpcClient,
  JsonlRpcError,
  JsonlRpcTransportError,
  type JsonlObject,
} from '../../transport/jsonlRpc.js';
import type { JsonRpcChannel } from '../../transport/jsonRpc.js';
import { PI_CAPABILITIES, PI_TOOL_FREE_CAPABILITIES } from './capabilities.js';
import {
  PI_ADAPTER_PROTOCOL_VERSION,
  PI_COMMAND,
  PI_EVENT,
  type PiAssistantMessage,
  type PiAssistantMessageEvent,
  type PiCommandDescriptor,
  piThinkingLevels,
  type PiModel,
  type PiStateResult,
} from './protocol.js';
import { detectPi, piConfigurationTargets, type PiDetection } from './settings.js';
import {
  inlinePreparedBlocks,
  itemUpsert,
  persistPreparedArtifacts,
  prepareJsonBlock,
  prepareTextBlock,
  type ArtifactContentClient,
  TranscriptEmitter,
} from '../../transcriptV2.js';
import { deliveryClassForEvent } from '../../rateTrace.js';
import { reasoningUpsert } from '../../reasoning.js';
import { piReasoningDelta, piReasoningParts } from './reasoning.js';
import { openPiChannel, type PiMcpLaunch, type PiMcpLaunchOptions } from './mcp/launch.js';
import { preparePiToolOutput } from './mcp/toolOutput.js';
import { classifyVendorFailure } from '../../vendorErrorMessage.js';

export const PI_HARNESS_ID = 'pi';
export const PI_ADAPTER_VERSION = PI_ADAPTER_PROTOCOL_VERSION;

type PiTaskTerminalStatus = 'completed' | 'interrupted' | 'failed' | 'cancelled';

export interface PiAdapterOptions {
  readonly emit: AdapterEventSink;
  readonly emitV2?: FlowControlledAdapterEventSink;
  readonly content?: ArtifactContentClient;
  readonly executablePath?: string;
  readonly spawnFn?: SpawnFn;
  readonly channelFactory?: (session: CreateSessionRequest) => JsonRpcChannel;
  readonly detectFn?: (request: DetectRequest) => Promise<PiDetection>;
  readonly mcpClientFactory?: PiMcpLaunchOptions['clientFactory'];
  readonly scopedStopGraceMs?: number;
}

interface PiSession extends AdapterSession {
  nativeSessionId: string | null;
  readonly client: JsonlRpcClient;
  readonly channel: JsonRpcChannel;
  readonly commands: Map<string, HarnessCommand>;
  commandFingerprint: string;
  isStreaming: boolean;
  /** The level Pi is currently on, so an unchanged choice costs no round trip. */
  thinkingLevel: string | null;
  activeTask: {
    readonly nativeTurnId: string;
    readonly execTurnId: string | null;
    started: boolean;
    terminalStatus: PiTaskTerminalStatus | null;
    errorMessage: string | null;
  } | null;
  /**
   * The assistant message currently being streamed, opened by `message_start`.
   *
   * Deltas carry no identity of their own, so this is what makes a live tail and
   * the durable item that replaces it the same thing. It is closed by
   * `message_end`, superseded by the next `message_start`, and cleared by any
   * turn or task terminal, so no item can be left open.
   */
  activeMessageId: string | null;
  messageCounter: number;
  eventCounter: number;
  /** Unique per opened session, so counter-numbered ids never repeat across runs. */
  readonly eventEpoch: string;
  closed: boolean;
  readonly transcriptProtocol: 'v1' | 'v2';
  readonly toolSnapshots: Map<string, { name: string; input: unknown }>;
  readonly toolFree: boolean;
  restrictedViolation: boolean;
  scopedToolsFailed: boolean;
}

export class PiAdapter implements HarnessAdapter {
  readonly harnessId = PI_HARNESS_ID;
  readonly adapterVersion = PI_ADAPTER_VERSION;
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;
  readonly supportsToolFreeOutput = true;

  private readonly sessions = new Map<string, PiSession>();
  private readonly mcpOwners = new Map<string, PiMcpLaunch>();

  private readonly transcript: TranscriptEmitter;

  constructor(private readonly options: PiAdapterOptions) {
    this.transcript = new TranscriptEmitter(options.emit, options.emitV2);
  }

  async detect(request: DetectRequest): Promise<HarnessInventoryItem> {
    const detection = await (this.options.detectFn ?? detectPi)({
      executablePath: request.executablePath ?? this.options.executablePath,
    });
    const base = {
      harnessId: PI_HARNESS_ID,
      displayName: 'Pi',
      tier: 'A' as const,
      adapterVersion: PI_ADAPTER_VERSION,
      capabilities: PI_CAPABILITIES,
      configuration: piConfigurationTargets(detection),
    };
    if (!detection.installed) {
      return {
        ...base,
        detected: false,
        readiness: 'not_installed',
        readinessDetail: 'Install the Pi command line tool to use it in Exec.',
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
    resumeSessionFile: string | null,
  ): Promise<AdapterSessionReady> {
    const session: PiSession = {
      sessionId: request.sessionId,
      bindingGeneration: request.bindingGeneration,
      nativeSessionId: null,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
      client: undefined as unknown as JsonlRpcClient,
      channel: undefined as unknown as JsonRpcChannel,
      commands: new Map(),
      commandFingerprint: '',
      isStreaming: false,
      thinkingLevel: null,
      activeTask: null,
      activeMessageId: null,
      messageCounter: 0,
      eventCounter: 0,
      eventEpoch: newEventEpoch(),
      closed: false,
      transcriptProtocol: request.transcriptProtocol ?? 'v1',
      ...(request.filePolicy ? { filePolicy: request.filePolicy } : {}),
      toolSnapshots: new Map(),
      toolFree: request.sessionMode === 'tool_free_output',
      restrictedViolation: false,
      scopedToolsFailed: false,
    };
    const channel = await this.openChannel(request, resumeSessionFile, () =>
      this.failScopedSession(session),
    );
    const client = new JsonlRpcClient({
      channel,
      onEvent: (event) => this.onEvent(session, event),
      onClose: (reason) => this.onClose(session, reason),
    });
    Object.assign(session, { channel, client });

    try {
      await this.mcpOwners.get(request.sessionId)?.waitReady(true);
      if (resumeSessionFile !== null) {
        const result = await client.request({
          type: PI_COMMAND.switchSession,
          sessionPath: resumeSessionFile,
        });
        if (result.cancelled === true) {
          throw new AdapterError(
            'unknown_session',
            'Pi could not reopen this conversation. Start a new one to continue.',
          );
        }
      }

      if (request.modelId) await this.setModel(client, request.modelId);
      const state = await this.getState(client);
      const sessionFile = state.sessionFile;
      if (!session.toolFree && (typeof sessionFile !== 'string' || sessionFile === '')) {
        throw new AdapterError('native_protocol_error', 'Pi did not return a persistent session.');
      }
      session.nativeSessionId = session.toolFree ? null : sessionFile as string;
      session.isStreaming = state.isStreaming === true;
      session.thinkingLevel = typeof state.thinkingLevel === 'string' ? state.thinkingLevel : null;
      Object.assign(session, { modelId: modelId(state.model) ?? request.modelId ?? null });

      const [models, commands] = await Promise.all([
        this.listModels(client, state.model, state.thinkingLevel),
        session.toolFree ? Promise.resolve([]) : this.listCommands(client),
      ]);
      session.commandFingerprint = fingerprintCommands(commands);
      for (const command of commands) session.commands.set(command.id, command);
      const mcpOwner = this.mcpOwners.get(request.sessionId);
      await mcpOwner?.waitReady();
      this.sessions.set(request.sessionId, session);

      return {
        session,
        capabilities: session.toolFree ? PI_TOOL_FREE_CAPABILITIES : PI_CAPABILITIES,
        models,
        commands,
      };
    } catch (error) {
      session.closed = true;
      client.close('the Pi session could not be started');
      const cleanup = this.closeChannel(channel, request.sessionId);
      try { await cleanup; } catch {
        this.sessions.set(request.sessionId, session);
        throw new AdapterStartupCleanupError('Exec could not finish closing this Pi conversation.', session, cleanup);
      }
      throw this.toAdapterError(error, 'Exec could not start a Pi session in this worktree.');
    }
  }

  private openChannel(
    request: CreateSessionRequest,
    resumeSessionFile: string | null,
    onScopedFailure: () => void,
  ): Promise<JsonRpcChannel> {
    return openPiChannel({
      request, resumeSessionFile, executablePath: this.options.executablePath,
      spawnFn: this.options.spawnFn, clientFactory: this.options.mcpClientFactory,
      channelFactory: this.options.channelFactory, onScopedFailure,
      scopedStopGraceMs: this.options.scopedStopGraceMs,
    }, this.mcpOwners);
  }

  async send(
    session: AdapterSession,
    exactText: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    this.mcpOwners.get(bound.sessionId)?.assertDispatchReady();
    if (bound.restrictedViolation) {
      throw new AdapterError('unsupported_capability', 'The private lesson writer could not continue.');
    }
    await this.applyThinkingLevel(bound, context?.effort);
    this.beginTask(bound, context);
    try {
      await this.notifyToolsUnavailable(bound);
      await bound.client.request({
        type: PI_COMMAND.prompt,
        // Byte for byte. Pi performs no Exec prompt assembly or rewriting.
        message: exactText,
        ...(bound.isStreaming ? { streamingBehavior: 'followUp' } : {}),
      });
    } catch (error) {
      bound.activeTask = null;
      throw this.toAdapterError(error, 'Pi could not start that task.');
    }
  }

  /** Steer an active Pi RPC turn (`O4.3`). */
  async inject(
    session: AdapterSession,
    exactText: string,
    _options?: InjectOptions,
  ): Promise<InjectOutcome> {
    const bound = this.require(session);
    if (!bound.activeTask && !bound.isStreaming) {
      return { injected: false, reason: 'no_active_turn' };
    }
    try {
      await bound.client.request({
        type: PI_COMMAND.prompt,
        message: exactText,
        streamingBehavior: 'steer',
      });
      return { injected: true };
    } catch (error) {
      throw this.toAdapterError(error, 'Pi could not steer the active turn.');
    }
  }

  async invokeCommand(
    session: AdapterSession,
    command: HarnessCommand,
    argumentText?: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    this.mcpOwners.get(bound.sessionId)?.assertDispatchReady();
    if (bound.toolFree) {
      throw new AdapterError('unsupported_capability', 'Private lesson writers cannot run commands.');
    }
    const native = bound.commands.get(command.id);
    if (!native || native.executable !== true) {
      throw new AdapterError('unsupported_capability', 'That Pi command is no longer available.');
    }
    this.beginTask(bound, context);
    const message =
      argumentText === undefined || argumentText === ''
        ? native.slash
        : `${native.slash} ${argumentText}`;
    try {
      await this.notifyToolsUnavailable(bound);
      await bound.client.request({
        type: PI_COMMAND.prompt,
        message,
        ...(bound.isStreaming ? { streamingBehavior: 'followUp' } : {}),
      });
    } catch (error) {
      bound.activeTask = null;
      throw this.toAdapterError(error, 'Pi could not run that command.');
    }
  }

  async respond(): Promise<void> {
    throw new AdapterError(
      'unsupported_capability',
      'Pi extensions cannot request input through Exec yet.',
    );
  }

  async interrupt(session: AdapterSession): Promise<void> {
    const bound = this.require(session);
    try {
      await bound.client.request({ type: PI_COMMAND.abort });
    } catch (error) {
      throw this.toAdapterError(error, 'Pi could not stop the current task.');
    }
  }

  async close(session: AdapterSession): Promise<void> {
    const bound = this.sessions.get(session.sessionId);
    const owner = this.mcpOwners.get(session.sessionId);
    if (!bound) {
      if (owner) { await owner.close(); this.mcpOwners.delete(session.sessionId); }
      return;
    }
    if (bound.closed && !owner) return;
    bound.closed = true;
    bound.client.close('the Pi session was closed');
    await this.closeChannel(bound.channel, bound.sessionId);
    this.sessions.delete(bound.sessionId);
  }

  async probeConfiguration(targetId: string): Promise<HarnessConfigurationTarget> {
    const detection = await (this.options.detectFn ?? detectPi)({
      executablePath: this.options.executablePath,
    });
    const target = piConfigurationTargets(detection).find((candidate) => candidate.id === targetId);
    if (!target) throw new AdapterError('invalid_request', 'That Pi setting is not available.');
    return target;
  }

  private async setModel(client: JsonlRpcClient, selectedModelId: string): Promise<void> {
    const separator = selectedModelId.indexOf('/');
    if (separator <= 0 || separator === selectedModelId.length - 1) {
      throw new AdapterError('invalid_request', 'Choose a Pi model from the Pi model list.');
    }
    await client.request({
      type: PI_COMMAND.setModel,
      provider: selectedModelId.slice(0, separator),
      modelId: selectedModelId.slice(separator + 1),
    });
  }

  /**
   * Move Pi's thinking level to the one chosen for this turn.
   *
   * Sent before the prompt because Pi applies the level to the run that
   * follows, and skipped when it would not change anything so an unchanged
   * setting costs no round trip. A refusal is logged, never fatal: the task
   * still runs, at the level Pi was already on, which beats refusing to send
   * someone's message because a dial would not move.
   */
  private async applyThinkingLevel(session: PiSession, effort: string | undefined): Promise<void> {
    if (!effort || effort === session.thinkingLevel) return;
    try {
      await session.client.request({ type: PI_COMMAND.setThinkingLevel, level: effort });
      session.thinkingLevel = effort;
    } catch (error) {
      this.log(`set_thinking_level failed: ${describe(error)}`);
    }
  }

  private async getState(client: JsonlRpcClient): Promise<PiStateResult> {
    return (await client.request({ type: PI_COMMAND.getState })) as unknown as PiStateResult;
  }

  private async listModels(
    client: JsonlRpcClient,
    current: PiModel | null | undefined,
    currentThinkingLevel?: string,
  ): Promise<HarnessModel[]> {
    try {
      const result = await client.request({ type: PI_COMMAND.getAvailableModels });
      const currentId = modelId(current);
      const models = Array.isArray(result.models) ? result.models : [];
      return models
        .map((value) => asPiModel(value))
        .filter((model): model is PiModel => model !== null)
        .map((model) => {
          const id = modelId(model);
          if (!id) return null;
          // Pi reports each model's own thinking controls, so the ladder is
          // derived from the catalog rather than from `get_available_thinking_levels`,
          // which only ever answers for the model that happens to be selected.
          const efforts = piThinkingLevels(model);
          return {
            id,
            displayName: model.displayName ?? model.name ?? id,
            isDefault: id === currentId,
            ...(typeof model.description === 'string' ? { description: model.description } : {}),
            ...(efforts.length > 0 ? { efforts: efforts.map((level) => ({ id: level })) } : {}),
            // The session's live level is the truthful default for the model it
            // is running, and Pi's own default (`medium`) for the rest.
            ...(id === currentId && currentThinkingLevel && efforts.includes(currentThinkingLevel)
              ? { defaultEffort: currentThinkingLevel }
              : efforts.includes('medium') ? { defaultEffort: 'medium' } : {}),
          };
        })
        .filter((model): model is HarnessModel => model !== null);
    } catch (error) {
      this.log(`get_available_models failed: ${describe(error)}`);
      return [];
    }
  }

  private async listCommands(client: JsonlRpcClient): Promise<HarnessCommand[]> {
    try {
      const result = await client.request({ type: PI_COMMAND.getCommands });
      const commands = Array.isArray(result.commands) ? result.commands : [];
      return commands
        .map((value) => asPiCommand(value))
        .filter((command): command is PiCommandDescriptor => command !== null)
        .flatMap((command) => {
          if (typeof command.name !== 'string' || command.name === '') return [];
          const slash = `/${command.name}`;
          return [
            {
              id: `pi:${command.name}`,
              slash,
              title: slash,
              ...(typeof command.description === 'string'
                ? { description: command.description }
                : {}),
              executable: true,
            },
          ];
        });
    } catch (error) {
      this.log(`get_commands failed: ${describe(error)}`);
      return [];
    }
  }

  // --- Pi event mapping -----------------------------------------------------

  private async onEvent(session: PiSession, event: JsonlObject): Promise<void> {
    if (session.closed) return;
    const type = typeof event.type === 'string' ? event.type : '';
    if (session.toolFree && (
      type.startsWith('tool_execution_') || type === PI_EVENT.extensionUiRequest
    )) {
      await this.rejectUnexpectedTool(session);
      return;
    }
    if (
      session.filePolicy === 'read_only'
      && type === PI_EVENT.toolExecutionStart
      && ['write', 'edit', 'patch', 'delete'].includes(String(event.toolName ?? '').toLowerCase())
    ) {
      void session.client.request({ type: PI_COMMAND.abort }).catch(() => undefined);
      return;
    }
    switch (type) {
      case PI_EVENT.agentStart:
        session.isStreaming = true;
        if (session.scopedToolsFailed) {
          void session.client.request({ type: PI_COMMAND.abort }).catch(() => undefined);
        }
        if (session.activeTask && !session.activeTask.started) {
          session.activeTask.started = true;
          await this.emitDurable(
            session,
            `${session.activeTask.nativeTurnId}:started`,
            {
              kind: 'turn',
              nativeTurnId: session.activeTask.nativeTurnId,
              status: 'started',
            },
          );
        }
        this.emit(session, this.nextEventId(session, 'phase-working'), {
          kind: 'phase_changed',
          phase: 'working',
        });
        return;

      case PI_EVENT.agentEnd:
        if (session.activeTask && event.willRetry !== true) {
          session.activeTask.terminalStatus = terminalStatusForPiEvent(event);
          const errText = extractPiEventError(event);
          if (errText) session.activeTask.errorMessage = errText;
        }
        return;

      case PI_EVENT.agentSettled: {
        session.isStreaming = false;
        // No live item outlives its task, however the task ended.
        session.activeMessageId = null;
        this.mcpOwners.get(session.sessionId)?.clearBackstop();
        const task = session.activeTask;
        session.activeTask = null;
        const terminalStatus =
          session.restrictedViolation || session.scopedToolsFailed
            ? 'failed'
            : task?.terminalStatus ?? null;
        if (task) {
          if (!task.started) {
            task.started = true;
            await this.emitDurable(session, `${task.nativeTurnId}:started`, {
              kind: 'turn', nativeTurnId: task.nativeTurnId, status: 'started',
            }, undefined, undefined, task.execTurnId ?? undefined);
          }
          if ((terminalStatus ?? 'failed') === 'failed' && !session.restrictedViolation && !session.scopedToolsFailed) {
            const classified = classifyVendorFailure(
              task.errorMessage ?? '',
              'Pi',
              'Pi could not complete this task.',
            );
            await this.emitDurable(
              session,
              this.nextEventId(session, 'task-error'),
              { kind: 'error', failure: classified },
              undefined,
              undefined,
              task.execTurnId ?? undefined,
            );
          }
          await this.emitDurable(
            session,
            `${task.nativeTurnId}:${terminalStatus ?? 'failed'}`,
            {
              kind: 'turn',
              nativeTurnId: task.nativeTurnId,
              status: terminalStatus ?? 'failed',
            },
            undefined,
            undefined,
            task.execTurnId ?? undefined,
          );
        }
        this.emit(session, this.nextEventId(session, 'phase-settled'), {
          kind: 'phase_changed',
          phase: terminalStatus === 'failed' ? 'failed' : 'idle',
        });
        void this.refreshCommands(session);
        return;
      }

      case PI_EVENT.extensionError:
        this.mcpOwners.get(session.sessionId)?.noteExtensionError(event.extensionPath);
        return;

      case PI_EVENT.turnStart:
        session.activeMessageId = null;
        return;

      case PI_EVENT.messageStart:
        this.onMessageStart(session, event);
        return;

      case PI_EVENT.turnEnd:
        session.activeMessageId = null;
        if (session.activeTask) {
          session.activeTask.terminalStatus = terminalStatusForPiEvent(event);
          const errText = extractPiEventError(event);
          if (errText) session.activeTask.errorMessage = errText;
        }
        return;

      case PI_EVENT.messageUpdate:
        this.onMessageUpdate(session, event);
        return;

      case PI_EVENT.messageEnd:
        await this.onMessageEnd(session, event);
        return;

      case PI_EVENT.toolExecutionStart:
      case PI_EVENT.toolExecutionEnd:
        await this.onToolEvent(session, event, type === PI_EVENT.toolExecutionEnd);
        return;

      case PI_EVENT.extensionUiRequest:
        this.declineExtensionUi(session, event);
        return;

      default:
        this.noteUnknownVendorNotification(type);
        return;
    }
  }

  /**
   * Open the assistant message the following deltas belong to.
   *
   * Pi emits `message_start` for user and tool-result messages too, so the role
   * decides whether anything is opened at all. A message left open by an
   * interrupted or retried stream is superseded here rather than lingering: the
   * durable item that follows is authoritative either way.
   */
  private onMessageStart(session: PiSession, event: JsonlObject): void {
    const message = asAssistantMessage(event.message);
    if (message?.role !== 'assistant') return;
    // Cleared first so the counter fallback inside `messageId` cannot hand this
    // message the previous one's id.
    session.activeMessageId = null;
    session.activeMessageId = this.messageId(session, message);
  }

  /**
   * Forward one streamed assistant text fragment.
   *
   * `message_update` carries no message, by design, so identity comes from the
   * item `message_start` opened. A fragment that arrives with nothing open is
   * dropped rather than invented: showing text under a fabricated id would leave
   * a tail that the durable item can never reconcile.
   *
   * Content indices are not tracked. Pi streams one content block at a time and
   * the committed message joins its text parts with nothing, so arrival order
   * alone reproduces the final text exactly.
   */
  private onMessageUpdate(session: PiSession, event: JsonlObject): void {
    const update = asObject(event.assistantMessageEvent) as PiAssistantMessageEvent | null;
    const reasoning = piReasoningDelta(session.activeMessageId, update);
    if (reasoning) {
      this.emit(session, this.nextEventId(session, `reasoning:${reasoning.itemId}`), reasoning);
      return;
    }
    if (update?.type !== 'text_delta' || typeof update.delta !== 'string') return;
    if (update.delta === '') return;
    const itemId = session.activeMessageId;
    if (itemId === null) {
      this.log('dropped a Pi text delta that arrived before its message started');
      return;
    }
    this.emit(session, this.nextEventId(session, `delta:${itemId}`), {
      kind: 'message_delta',
      itemId,
      text: update.delta,
    });
  }

  private async onMessageEnd(session: PiSession, event: JsonlObject): Promise<void> {
    const message = asAssistantMessage(event.message);
    if (message?.role !== 'assistant') return;
    if (session.toolFree && Array.isArray(message.content) && message.content.some(
      (part) => asObject(part)?.type === 'toolCall',
    )) {
      await this.rejectUnexpectedTool(session);
      return;
    }
    const rawMsg = asObject(event.message);
    if (rawMsg?.stopReason === 'error' && typeof rawMsg.errorMessage === 'string' && rawMsg.errorMessage.trim() !== '' && session.activeTask) {
      session.activeTask.errorMessage = rawMsg.errorMessage;
    }
    const usage = piUsageEvent(message);
    // The open item wins over anything derivable from this frame, so the stored
    // message always lands on the id the live text was shown under.
    const itemId = session.activeMessageId ?? this.messageId(session, message);
    // Saved thinking supersedes its live deltas, and comes first: a message with
    // thinking and a tool call has no text and returns below.
    if (session.transcriptProtocol === 'v2') {
      for (const part of piReasoningParts(itemId, message.content)) {
        const canonicalKey = `reasoning/${part.itemId}`;
        const upsert = reasoningUpsert({ canonicalKey, nativeItemId: part.itemId, text: part.text });
        if (upsert) await this.emitDurable(session, `upsert:${canonicalKey}:1`, upsert);
      }
    }
    const text = assistantText(message);
    if (text === null) {
      if (usage) this.emit(session, this.nextEventId(session, 'usage'), usage);
      return;
    }
    if (session.transcriptProtocol === 'v2') {
      const prepared = [prepareTextBlock('text', 'assistant.text', text, 1)];
      await this.emitDurable(session, `upsert:message/${itemId}:1`, itemUpsert({
        canonicalKey: `message/${itemId}`,
        nativeItemId: itemId,
        revision: 1,
        semanticType: 'assistant.message',
        normalizedStatus: 'succeeded',
        blocks: inlinePreparedBlocks(`message/${itemId}`, prepared),
      }));
      await persistPreparedArtifacts(
        this.options.content,
        session,
        session.activeTask?.execTurnId ?? null,
        `message/${itemId}`,
        prepared,
      );
    } else {
      await this.emitDurable(session, `message:${itemId}:completed`, {
        kind: 'message_completed', itemId, text,
      });
    }
    session.activeMessageId = null;
    if (usage) this.emit(session, this.nextEventId(session, 'usage'), usage);
  }

  /**
   * Mint the item identity for one assistant message.
   *
   * Pi assistant messages carry no `id` in RPC events, only a creation
   * timestamp. A timestamp is not a uniqueness contract: two messages produced
   * inside the same millisecond would share one, and two items sharing a key
   * means one silently overwrites the other in the transcript.
   *
   * So identity is minted here, from a per-session counter that no vendor can
   * collide, and the vendor timestamp is kept only as the disambiguating
   * metadata it actually is. The counter keeps the key stable across replays of
   * the same session, which is what makes a recorded transcript reproducible,
   * and the timestamp keeps it distinct across two bindings of one conversation,
   * where the counter restarts from zero.
   *
   * Callers anchor the result at `message_start` and reuse it for every delta
   * and for the completion, so identity never depends on a field repeating.
   */
  private messageId(session: PiSession, message: PiAssistantMessage): string {
    if (typeof message.id === 'string' && message.id !== '') return message.id;
    session.messageCounter += 1;
    const ordinal = session.messageCounter;
    if (typeof message.timestamp === 'number' && Number.isFinite(message.timestamp)) {
      return `assistant-${message.timestamp}-${ordinal}`;
    }
    return session.transcriptProtocol === 'v2'
      ? `live-${randomUUID()}`
      : `${session.activeTask?.nativeTurnId ?? `turn:${session.eventEpoch}`}:message:${ordinal}`;
  }

  private async onToolEvent(session: PiSession, event: JsonlObject, completed: boolean): Promise<void> {
    const itemId = typeof event.toolCallId === 'string' ? event.toolCallId : null;
    const name = typeof event.toolName === 'string' ? event.toolName : null;
    if (!itemId || !name) return;
    if (!completed) session.toolSnapshots.set(itemId, { name, input: event.args ?? event.input ?? {} });
    if (session.transcriptProtocol === 'v2') {
      const revision = completed ? 1 : 0;
      const snapshot = session.toolSnapshots.get(itemId);
      const prepared = [
        prepareJsonBlock('input', 'tool.input', snapshot?.input ?? event.args ?? {}, revision, 0, 'Input'),
      ];
      if (completed) {
        prepared.push(...preparePiToolOutput(
          event.result ?? event.output ?? null,
          snapshot?.name ?? name,
          revision,
          this.options.content !== undefined && session.activeTask?.execTurnId != null,
        ));
      }
      const canonicalKey = `tool/${itemId}`;
      await this.emitDurable(session, `upsert:tool/${itemId}:${revision}`, itemUpsert({
        canonicalKey,
        nativeItemId: itemId,
        revision,
        semanticType: 'tool.call',
        title: snapshot?.name ?? name,
        normalizedStatus: completed ? (event.isError === true ? 'failed' : 'succeeded') : 'working',
        blocks: inlinePreparedBlocks(canonicalKey, prepared),
      }));
      await persistPreparedArtifacts(
        this.options.content,
        session,
        session.activeTask?.execTurnId ?? null,
        canonicalKey,
        prepared,
      );
    } else {
      await this.emitDurable(session, `tool:${itemId}:${completed ? 'completed' : 'started'}`, {
        kind: 'activity', itemId, label: name,
        status: completed ? (event.isError === true ? 'failed' : 'succeeded') : 'started',
      });
    }
  }

  private async notifyToolsUnavailable(session: PiSession): Promise<void> {
    if (!this.mcpOwners.get(session.sessionId)?.takeUnavailableNotice()) return;
    await this.emitDurable(session, this.nextEventId(session, 'tools-unavailable'), {
      kind: 'activity',
      itemId: `exec-tools:${session.eventEpoch}`,
      label: 'Exec tools unavailable',
      status: 'failed',
    });
  }

  private failScopedSession(session: PiSession): void {
    if (session.closed) return;
    session.scopedToolsFailed = true;
    if (!session.activeTask) return;
    session.activeTask.terminalStatus = 'failed';
    void session.client.request({ type: PI_COMMAND.abort }).catch(() => undefined);
    this.mcpOwners.get(session.sessionId)?.armBackstop(() => {
      if (!session.closed && session.activeTask) {
        this.onClose(session, 'Exec tools became unavailable');
      }
    });
  }

  private async rejectUnexpectedTool(session: PiSession): Promise<void> {
    if (session.restrictedViolation) return;
    session.restrictedViolation = true;
    await this.emitDurable(session, this.nextEventId(session, 'unexpected-tool'), {
      kind: 'activity', itemId: `unexpected-tool:${session.eventEpoch}`,
      label: 'Unexpected tool use', status: 'failed',
    });
    void session.client.request({ type: PI_COMMAND.abort }).catch(() => undefined);
  }

  /**
   * T5 deliberately does not expose Pi extension dialogs yet. Answering a
   * dialog as cancelled is the only safe outcome: silence would deadlock the
   * agent behind a request the UI cannot honestly render.
   */
  private declineExtensionUi(session: PiSession, event: JsonlObject): void {
    const id = event.id;
    if (typeof id !== 'string' && typeof id !== 'number') return;
    session.client.notify({
      type: PI_COMMAND.extensionUiResponse,
      id: String(id),
      cancelled: true,
    });
  }

  private async refreshCommands(session: PiSession): Promise<void> {
    if (session.closed || session.toolFree) return;
    const commands = await this.listCommands(session.client);
    if (session.closed) return;
    const fingerprint = fingerprintCommands(commands);
    if (fingerprint === session.commandFingerprint) return;
    session.commandFingerprint = fingerprint;
    session.commands.clear();
    for (const command of commands) session.commands.set(command.id, command);
    this.emit(session, this.nextEventId(session, 'commands-changed'), {
      kind: 'commands_changed',
      commands,
    });
  }

  private onClose(session: PiSession, reason: string): void {
    session.isStreaming = false;
    session.activeMessageId = null;
    if (session.closed) return;
    session.closed = true;
    if (this.mcpOwners.has(session.sessionId)) {
      void this.close(session).catch(() => this.log('Pi cleanup remains pending.'));
    } else this.sessions.delete(session.sessionId);
    this.log(`session ${session.sessionId} ended: ${reason}`);
    void this.settleUnexpectedClose(session).catch((error) => {
      this.log(`failed to persist the unexpected close for ${session.sessionId}: ${describe(error)}`);
    });
  }

  private async settleUnexpectedClose(session: PiSession): Promise<void> {
    const task = session.activeTask;
    session.activeTask = null;
    if (task && !task.started) {
      task.started = true;
      await this.emitDurable(session, `${task.nativeTurnId}:started`, {
        kind: 'turn',
        nativeTurnId: task.nativeTurnId,
        status: 'started',
      }, undefined, undefined, task.execTurnId ?? undefined);
    }
    await this.emitDurable(session, this.nextEventId(session, 'closed'), {
      kind: 'error',
      failure: {
        code: 'native_protocol_error',
        message: 'Pi stopped unexpectedly. Send your task again to restart it.',
        retryable: true,
      },
    }, undefined, 'process_exit', task?.execTurnId ?? undefined);
    if (task) {
      await this.emitDurable(session, `${task.nativeTurnId}:failed`, {
        kind: 'turn',
        nativeTurnId: task.nativeTurnId,
        status: 'failed',
      }, undefined, undefined, task.execTurnId ?? undefined);
    }
    this.emit(session, this.nextEventId(session, 'phase-failed'), {
      kind: 'phase_changed',
      phase: 'failed',
    });
  }

  private require(session: AdapterSession): PiSession {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed) {
      throw new AdapterError(
        'unknown_session',
        'This conversation is no longer connected to Pi.',
        true,
      );
    }
    return bound;
  }

  private emit(
    session: PiSession,
    eventId: string,
    event: HarnessEvent,
    runtime?: AdapterEvent['runtime'],
    bindingExit?: AdapterEvent['bindingExit'],
  ): void {
    const adapterEvent = {
      eventId: `${session.sessionId}:${eventId}`,
      bindingGeneration: session.bindingGeneration,
      ...(session.activeTask?.execTurnId
        ? { execTurnId: session.activeTask.execTurnId }
        : {}),
      ...(runtime ? { runtime } : {}),
      ...(bindingExit ? { bindingExit } : {}),
      event,
    };
    if (session.transcriptProtocol !== 'v2') {
      this.options.emit(session.sessionId, adapterEvent);
      return;
    }
    if (deliveryClassForEvent(event) === 'transient') this.transcript.transient(session, adapterEvent);
    else if (['phase_changed', 'commands_changed', 'models_changed', 'usage'].includes(event.kind)) {
      this.transcript.coalesced(session, adapterEvent);
    } else {
      void this.transcript.durable(session, adapterEvent).catch(() => undefined);
    }
  }

  private emitDurable(
    session: PiSession,
    eventId: string,
    event: HarnessEvent,
    runtime?: AdapterEvent['runtime'],
    bindingExit?: AdapterEvent['bindingExit'],
    execTurnId?: string,
  ): Promise<void> {
    const turnId = execTurnId ?? session.activeTask?.execTurnId ?? undefined;
    return this.transcript.durable(session, {
      eventId: `${session.sessionId}:${eventId}`,
      bindingGeneration: session.bindingGeneration,
      ...(turnId ? { execTurnId: turnId } : {}),
      ...(runtime ? { runtime } : {}),
      ...(bindingExit ? { bindingExit } : {}),
      event,
    });
  }

  private beginTask(session: PiSession, context?: TurnDispatchContext): void {
    if (session.activeTask) {
      throw new AdapterError('invalid_request', 'This Pi conversation is already working.');
    }
    session.activeTask = {
      nativeTurnId: this.nextEventId(session, 'task'),
      execTurnId: context?.execTurnId ?? null,
      started: false,
      terminalStatus: null,
      errorMessage: null,
    };
  }

  private nextEventId(session: PiSession, prefix: string): string {
    session.eventCounter += 1;
    return `${prefix}:${session.eventEpoch}:${session.eventCounter}`;
  }

  private noteUnknownVendorNotification(type: unknown): void {
    noteUnknownVendorEvent(this.harnessId, 'vendor_notification', type);
  }

  private toAdapterError(error: unknown, fallback: string): AdapterError {
    if (error instanceof AdapterError) return error;
    if (error instanceof JsonlRpcError) {
      return new AdapterError('native_protocol_error', error.message || fallback, true);
    }
    if (error instanceof JsonlRpcTransportError) {
      return error.kind === 'timeout'
        ? new AdapterError('timeout', 'Pi did not respond in time.', true)
        : new AdapterError('native_protocol_error', 'Exec lost its connection to Pi.', true);
    }
    this.log(`unexpected failure: ${describe(error)}`);
    return new AdapterError('internal_error', fallback, true);
  }

  private async closeChannel(channel: JsonRpcChannel, sessionId: string): Promise<void> {
    const owner = this.mcpOwners.get(sessionId);
    if (owner) { await owner.close(); this.mcpOwners.delete(sessionId); }
    else if (channel instanceof ChildProcessChannel) await channel.close();
  }

  private log(message: string): void {
    process.stderr.write(`[${PI_HARNESS_ID}] ${message}\n`);
  }
}

function asObject(value: unknown): JsonlObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonlObject)
    : null;
}

function asPiModel(value: unknown): PiModel | null {
  return asObject(value) as PiModel | null;
}

function asPiCommand(value: unknown): PiCommandDescriptor | null {
  return asObject(value) as PiCommandDescriptor | null;
}

function asAssistantMessage(value: unknown): PiAssistantMessage | null {
  return asObject(value) as PiAssistantMessage | null;
}

function terminalStatusForPiEvent(event: JsonlObject): PiTaskTerminalStatus {
  let message = asObject(event.message);
  if (!message && Array.isArray(event.messages)) {
    for (let index = event.messages.length - 1; index >= 0; index -= 1) {
      const candidate = asObject(event.messages[index]);
      if (candidate?.role === 'assistant') {
        message = candidate;
        break;
      }
    }
  }
  switch (message?.stopReason) {
    case 'aborted':
      return 'interrupted';
    case 'cancelled':
      return 'cancelled';
    case 'error':
      return 'failed';
    default:
      return 'completed';
  }
}

function extractPiEventError(event: JsonlObject): string | null {
  if (typeof event.errorMessage === 'string' && event.errorMessage.trim() !== '') return event.errorMessage;
  const direct = asObject(event.message);
  if (direct && typeof direct.errorMessage === 'string' && direct.errorMessage.trim() !== '') {
    return direct.errorMessage;
  }
  if (Array.isArray(event.messages)) {
    for (let index = event.messages.length - 1; index >= 0; index -= 1) {
      const candidate = asObject(event.messages[index]);
      if (candidate?.role === 'assistant' && typeof candidate.errorMessage === 'string' && candidate.errorMessage.trim() !== '') {
        return candidate.errorMessage;
      }
    }
  }
  return null;
}

function modelId(model: PiModel | null | undefined): string | null {
  if (!model || typeof model.provider !== 'string' || typeof model.id !== 'string') return null;
  // Pi reports an `unknown` placeholder before a provider/model has been
  // configured. Persisting `unknown/unknown` as selected provenance would be a
  // false claim, so leave the binding model null until Pi reports a real one.
  if (model.provider === 'unknown' || model.id === 'unknown') return null;
  return `${model.provider}/${model.id}`;
}

function assistantText(message: PiAssistantMessage): string | null {
  if (typeof message.text === 'string') return message.text;
  if (!Array.isArray(message.content)) return null;
  const text = message.content
    .map((part) => asObject(part))
    .filter(
      (part): part is JsonlObject =>
        part !== null && part.type === 'text' && typeof part.text === 'string',
    )
    .map((part) => part.text as string)
    .join('');
  return text === '' ? null : text;
}

function fingerprintCommands(commands: HarnessCommand[]): string {
  return JSON.stringify(
    commands.map(({ id, slash, description }) => [id, slash, description ?? '']),
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Pi attaches usage to each completed assistant response, including responses
 * before and after tool calls. Each is therefore a turn-scoped delta, never a
 * session snapshot. Pi documents `cost` as a calculation from model pricing,
 * so it is retained as a harness estimate, not presented as billed USD.
 */
function piUsageEvent(message: PiAssistantMessage): Extract<HarnessEvent, { kind: 'usage' }> | null {
  const usage = asObject(message.usage);
  if (!usage) return null;
  const inputTokens = nonNegativeInteger(usage.input);
  const outputTokens = nonNegativeInteger(usage.output);
  const cachedReadTokens = nonNegativeInteger(usage.cacheRead);
  const cachedWriteTokens = nonNegativeInteger(usage.cacheWrite);
  const reasoningOutputTokens = nonNegativeInteger(usage.reasoning);
  const totalTokens = nonNegativeInteger(usage.totalTokens);
  const cost = asObject(usage.cost);
  const inputCostUsdMicros = usdMicros(cost?.input);
  const outputCostUsdMicros = usdMicros(cost?.output);
  const cachedReadCostUsdMicros = usdMicros(cost?.cacheRead);
  const cachedWriteCostUsdMicros = usdMicros(cost?.cacheWrite);
  const totalCostUsdMicros = usdMicros(cost?.total);
  const hasTokens = inputTokens !== undefined
    || outputTokens !== undefined
    || cachedReadTokens !== undefined
    || cachedWriteTokens !== undefined
    || reasoningOutputTokens !== undefined
    || totalTokens !== undefined;
  const hasCost = inputCostUsdMicros !== undefined
    || outputCostUsdMicros !== undefined
    || cachedReadCostUsdMicros !== undefined
    || cachedWriteCostUsdMicros !== undefined
    || totalCostUsdMicros !== undefined;
  if (!hasTokens && !hasCost) return null;
  return {
    kind: 'usage',
    scope: 'turn',
    aggregation: 'incremental',
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedReadTokens !== undefined ? { cachedReadTokens } : {}),
    ...(cachedWriteTokens !== undefined ? { cachedWriteTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(hasCost ? {
      costSource: 'harness_estimated' as const,
      ...(inputCostUsdMicros !== undefined ? { inputCostUsdMicros } : {}),
      ...(outputCostUsdMicros !== undefined ? { outputCostUsdMicros } : {}),
      ...(cachedReadCostUsdMicros !== undefined ? { cachedReadCostUsdMicros } : {}),
      ...(cachedWriteCostUsdMicros !== undefined ? { cachedWriteCostUsdMicros } : {}),
      ...(totalCostUsdMicros !== undefined ? { totalCostUsdMicros } : {}),
    } : {}),
  };
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function usdMicros(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  const micros = Math.round(value * 1_000_000);
  return Number.isSafeInteger(micros) ? micros : undefined;
}
