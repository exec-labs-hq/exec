/**
 * Pi RPC pack.
 *
 * One persistent `pi --mode rpc` process serves one Exec conversation. Pi owns
 * the native session file and its provider configuration; Exec owns only the
 * durable binding to that file and the presentation-safe event stream.
 */

import { AdapterError } from '../../adapter.js';
import type {
  AdapterEventSink,
  AdapterSession,
  AdapterSessionReady,
  CreateSessionRequest,
  DetectRequest,
  HarnessAdapter,
  ResumeSessionRequest,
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
import { PI_CAPABILITIES } from './capabilities.js';
import {
  PI_ADAPTER_PROTOCOL_VERSION,
  PI_COMMAND,
  PI_EVENT,
  type PiAssistantMessage,
  type PiCommandDescriptor,
  type PiModel,
  type PiStateResult,
} from './protocol.js';
import { detectPi, piConfigurationTargets, type PiDetection } from './settings.js';

export const PI_HARNESS_ID = 'pi';
export const PI_ADAPTER_VERSION = PI_ADAPTER_PROTOCOL_VERSION;

export interface PiAdapterOptions {
  readonly emit: AdapterEventSink;
  readonly executablePath?: string;
  readonly spawnFn?: SpawnFn;
  readonly channelFactory?: (session: CreateSessionRequest) => JsonRpcChannel;
  readonly detectFn?: (request: DetectRequest) => Promise<PiDetection>;
}

interface PiSession extends AdapterSession {
  nativeSessionId: string | null;
  readonly client: JsonlRpcClient;
  readonly channel: JsonRpcChannel;
  readonly commands: Map<string, HarnessCommand>;
  commandFingerprint: string;
  isStreaming: boolean;
  activeTurnId: string | null;
  activeMessageId: string | null;
  messageCounter: number;
  eventCounter: number;
  closed: boolean;
}

export class PiAdapter implements HarnessAdapter {
  readonly harnessId = PI_HARNESS_ID;
  readonly adapterVersion = PI_ADAPTER_VERSION;

  private readonly sessions = new Map<string, PiSession>();

  constructor(private readonly options: PiAdapterOptions) {}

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
    const channel = this.openChannel(request);
    const session: PiSession = {
      sessionId: request.sessionId,
      nativeSessionId: null,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
      client: undefined as unknown as JsonlRpcClient,
      channel,
      commands: new Map(),
      commandFingerprint: '',
      isStreaming: false,
      activeTurnId: null,
      activeMessageId: null,
      messageCounter: 0,
      eventCounter: 0,
      closed: false,
    };
    const client = new JsonlRpcClient({
      channel,
      onEvent: (event) => this.onEvent(session, event),
      onClose: (reason) => this.onClose(session, reason),
    });
    Object.assign(session, { client });

    try {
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
      if (typeof sessionFile !== 'string' || sessionFile === '') {
        throw new AdapterError('native_protocol_error', 'Pi did not return a persistent session.');
      }
      session.nativeSessionId = sessionFile;
      session.isStreaming = state.isStreaming === true;
      Object.assign(session, { modelId: modelId(state.model) ?? request.modelId ?? null });

      const [models, commands] = await Promise.all([
        this.listModels(client, state.model),
        this.listCommands(client),
      ]);
      session.commandFingerprint = fingerprintCommands(commands);
      for (const command of commands) session.commands.set(command.id, command);
      this.sessions.set(request.sessionId, session);

      return { session, capabilities: PI_CAPABILITIES, models, commands };
    } catch (error) {
      client.close('the Pi session could not be started');
      await this.closeChannel(channel);
      throw this.toAdapterError(error, 'Exec could not start a Pi session in this worktree.');
    }
  }

  private openChannel(request: CreateSessionRequest): JsonRpcChannel {
    if (this.options.channelFactory) return this.options.channelFactory(request);
    return new ChildProcessChannel({
      command: this.options.executablePath ?? 'pi',
      args: ['--mode', 'rpc'],
      cwd: request.worktreePath,
      logTag: PI_HARNESS_ID,
      spawnFn: this.options.spawnFn,
    });
  }

  async send(session: AdapterSession, exactText: string): Promise<void> {
    const bound = this.require(session);
    try {
      await bound.client.request({
        type: PI_COMMAND.prompt,
        // Byte for byte. Pi performs no Exec prompt assembly or rewriting.
        message: exactText,
        ...(bound.isStreaming ? { streamingBehavior: 'followUp' } : {}),
      });
    } catch (error) {
      throw this.toAdapterError(error, 'Pi could not start that task.');
    }
  }

  async invokeCommand(
    session: AdapterSession,
    command: HarnessCommand,
    argumentText?: string,
  ): Promise<void> {
    const bound = this.require(session);
    const native = bound.commands.get(command.id);
    if (!native || native.executable !== true) {
      throw new AdapterError('unsupported_capability', 'That Pi command is no longer available.');
    }
    const message =
      argumentText === undefined || argumentText === ''
        ? native.slash
        : `${native.slash} ${argumentText}`;
    try {
      await bound.client.request({
        type: PI_COMMAND.prompt,
        message,
        ...(bound.isStreaming ? { streamingBehavior: 'followUp' } : {}),
      });
    } catch (error) {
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
    if (!bound || bound.closed) return;
    bound.closed = true;
    this.sessions.delete(bound.sessionId);
    bound.client.close('the Pi session was closed');
    await this.closeChannel(bound.channel);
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

  private async getState(client: JsonlRpcClient): Promise<PiStateResult> {
    return (await client.request({ type: PI_COMMAND.getState })) as unknown as PiStateResult;
  }

  private async listModels(
    client: JsonlRpcClient,
    current: PiModel | null | undefined,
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
          return {
            id,
            displayName: model.displayName ?? model.name ?? id,
            isDefault: id === currentId,
            ...(typeof model.description === 'string' ? { description: model.description } : {}),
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

  private onEvent(session: PiSession, event: JsonlObject): void {
    const type = typeof event.type === 'string' ? event.type : '';
    switch (type) {
      case PI_EVENT.agentStart:
        session.isStreaming = true;
        this.emit(session, this.nextEventId(session, 'phase-working'), {
          kind: 'phase_changed',
          phase: 'working',
        });
        return;

      case PI_EVENT.agentSettled:
        session.isStreaming = false;
        this.emit(session, this.nextEventId(session, 'phase-idle'), {
          kind: 'phase_changed',
          phase: 'idle',
        });
        void this.refreshCommands(session);
        return;

      case PI_EVENT.turnStart: {
        const turnId = this.nextEventId(session, 'turn');
        session.activeTurnId = turnId;
        session.activeMessageId = null;
        this.emit(session, `${turnId}:started`, {
          kind: 'turn',
          nativeTurnId: turnId,
          status: 'started',
        });
        return;
      }

      case PI_EVENT.turnEnd: {
        const turnId = session.activeTurnId ?? this.nextEventId(session, 'turn');
        session.activeTurnId = null;
        session.activeMessageId = null;
        this.emit(session, `${turnId}:completed`, {
          kind: 'turn',
          nativeTurnId: turnId,
          status: 'completed',
        });
        return;
      }

      case PI_EVENT.messageUpdate:
        this.onMessageUpdate(session, event);
        return;

      case PI_EVENT.messageEnd:
        this.onMessageEnd(session, event);
        return;

      case PI_EVENT.toolExecutionStart:
      case PI_EVENT.toolExecutionEnd:
        this.onToolEvent(session, event, type === PI_EVENT.toolExecutionEnd);
        return;

      case PI_EVENT.extensionUiRequest:
        this.declineExtensionUi(session, event);
        return;

      default:
        return;
    }
  }

  private onMessageUpdate(session: PiSession, event: JsonlObject): void {
    const message = asAssistantMessage(event.message);
    const update = asObject(event.assistantMessageEvent);
    if (
      message?.role !== 'assistant' ||
      update?.type !== 'text_delta' ||
      typeof update.delta !== 'string'
    )
      return;
    const itemId = this.messageId(session, message);
    this.emit(session, this.nextEventId(session, `delta:${itemId}`), {
      kind: 'message_delta',
      itemId,
      text: update.delta,
    });
  }

  private onMessageEnd(session: PiSession, event: JsonlObject): void {
    const message = asAssistantMessage(event.message);
    if (message?.role !== 'assistant') return;
    const itemId = this.messageId(session, message);
    const text = assistantText(message);
    if (text === null) return;
    this.emit(session, `message:${itemId}:completed`, {
      kind: 'message_completed',
      itemId,
      text,
    });
    session.activeMessageId = null;
  }

  /**
   * Pi 0.83 assistant messages do not carry an `id` in RPC events.
   * Their creation timestamp is stable across update and end frames, so it is
   * the preferred native identity. The turn-local fallback covers older or
   * extension-produced messages that omit both fields without dropping text.
   */
  private messageId(session: PiSession, message: PiAssistantMessage): string {
    if (typeof message.id === 'string' && message.id !== '') return message.id;
    if (typeof message.timestamp === 'number' && Number.isFinite(message.timestamp)) {
      return `assistant-${message.timestamp}`;
    }
    if (session.activeMessageId) return session.activeMessageId;
    session.messageCounter += 1;
    session.activeMessageId = `${session.activeTurnId ?? 'turn'}:message:${session.messageCounter}`;
    return session.activeMessageId;
  }

  private onToolEvent(session: PiSession, event: JsonlObject, completed: boolean): void {
    const itemId = typeof event.toolCallId === 'string' ? event.toolCallId : null;
    const name = typeof event.toolName === 'string' ? event.toolName : null;
    if (!itemId || !name) return;
    this.emit(session, `tool:${itemId}:${completed ? 'completed' : 'started'}`, {
      kind: 'activity',
      itemId,
      label: name,
      status: completed ? (event.isError === true ? 'failed' : 'succeeded') : 'started',
    });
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
    if (session.closed) return;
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
    session.activeTurnId = null;
    session.activeMessageId = null;
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session.sessionId);
    this.log(`session ${session.sessionId} ended: ${reason}`);
    this.emit(session, this.nextEventId(session, 'closed'), {
      kind: 'error',
      failure: {
        code: 'native_protocol_error',
        message: 'Pi stopped unexpectedly. Send your task again to restart it.',
        retryable: true,
      },
    });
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

  private emit(session: PiSession, eventId: string, event: HarnessEvent): void {
    this.options.emit(session.sessionId, { eventId: `${session.sessionId}:${eventId}`, event });
  }

  private nextEventId(session: PiSession, prefix: string): string {
    session.eventCounter += 1;
    return `${prefix}:${session.eventCounter}`;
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

  private async closeChannel(channel: JsonRpcChannel): Promise<void> {
    if (channel instanceof ChildProcessChannel) await channel.close();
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
