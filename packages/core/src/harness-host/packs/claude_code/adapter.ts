/**
 * Claude Agent SDK pack.
 *
 * A conversation owns one persistent SDK query with streaming input. Exec does
 * not script the Claude terminal UI, synthesize a system prompt, or decide tool
 * permissions. It forwards exact user text, renders native events, and returns
 * only a user's explicit approval to `canUseTool`.
 */

import { spawn } from 'node:child_process';

import {
  query as sdkQuery,
  type CanUseTool,
  type ModelInfo,
  type Options,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  type SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';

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
import { allowlistedEnvironment, type SpawnFn } from '../../transport/childProcessChannel.js';
import { CLAUDE_CODE_CAPABILITIES } from './capabilities.js';
import {
  CLAUDE_CODE_ADAPTER_VERSION,
  CLAUDE_CODE_HARNESS_ID,
  CLAUDE_SYSTEM_EVENT,
} from './protocol.js';
import {
  claudeCodeConfigurationTargets,
  detectClaudeCode,
  findExecutableOnPath,
  type ClaudeCodeDetection,
} from './settings.js';

/** Minimal seam over the SDK's `query` export, injected for fixture tests. */
export type ClaudeQueryFactory = (params: {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options?: Options;
}) => Query;

export interface ClaudeCodeAdapterOptions {
  readonly emit: AdapterEventSink;
  readonly executablePath?: string;
  /** Keychain-owned and injected only into this Harness Host process. */
  readonly apiKey?: string;
  readonly spawnFn?: SpawnFn;
  readonly queryFactory?: ClaudeQueryFactory;
  readonly detectFn?: (request: DetectRequest) => Promise<ClaudeCodeDetection>;
  readonly findExecutable?: (name: string) => Promise<string | undefined>;
}

interface PendingApproval {
  readonly resolve: (result: PermissionResult) => void;
  readonly signal: AbortSignal;
  readonly abort: () => void;
}

interface ClaudeCodeSession extends AdapterSession {
  nativeSessionId: string | null;
  readonly query: Query;
  readonly input: AsyncInputQueue<SDKUserMessage>;
  readonly commands: Map<string, HarnessCommand>;
  readonly pendingApprovals: Map<string, PendingApproval>;
  eventCounter: number;
  activeTurnId: string | null;
  modelId: string | null;
  /** Resolves only after the SDK has confirmed the persisted native session. */
  readonly nativeSessionReady: Deferred<string>;
  closed: boolean;
}

export class ClaudeCodeAdapter implements HarnessAdapter {
  readonly harnessId = CLAUDE_CODE_HARNESS_ID;
  readonly adapterVersion = CLAUDE_CODE_ADAPTER_VERSION;

  private readonly sessions = new Map<string, ClaudeCodeSession>();

  constructor(private readonly options: ClaudeCodeAdapterOptions) {}

  async detect(request: DetectRequest): Promise<HarnessInventoryItem> {
    const detection = await (this.options.detectFn ?? detectClaudeCode)({
      executablePath: request.executablePath ?? this.options.executablePath,
      findExecutable: this.options.findExecutable,
    });
    const base = {
      harnessId: CLAUDE_CODE_HARNESS_ID,
      // The Agent SDK's product-facing name. The executable remains `claude`.
      displayName: 'Claude Code',
      tier: 'A' as const,
      adapterVersion: CLAUDE_CODE_ADAPTER_VERSION,
      capabilities: CLAUDE_CODE_CAPABILITIES,
      configuration: claudeCodeConfigurationTargets(detection, Boolean(this.options.apiKey)),
    };
    if (!detection.installed) {
      return {
        ...base,
        detected: false,
        readiness: 'not_installed',
        readinessDetail: 'Install the Claude command line tool to use Claude Code in Exec.',
        models: [],
      };
    }
    return {
      ...base,
      detected: true,
      ...(detection.version ? { version: detection.version } : {}),
      // Credential verification is a session concern. Detection never reads a
      // credential file or tells the renderer whether a secret exists.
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
    resumeSessionId: string | null,
  ): Promise<AdapterSessionReady> {
    const executablePath = await this.resolveExecutable();
    if (!executablePath) {
      throw new AdapterError(
        'not_installed',
        'Install the Claude command line tool to use Claude Code in Exec.',
      );
    }

    const input = new AsyncInputQueue<SDKUserMessage>();
    const nativeSessionReady = new Deferred<string>();
    // The SDK receives `canUseTool` while the query is being created, before
    // the session object can exist. Keep a tiny, explicit holder so an unusual
    // synchronous SDK callback is denied rather than touching a temporal-dead-
    // zone binding or accidentally being allowed.
    const sessionRef: { current: ClaudeCodeSession | null } = { current: null };
    const canUseTool: CanUseTool = (toolName, toolInput, permission) => {
      const active = sessionRef.current;
      return active
        ? this.onPermissionRequest(active, toolName, toolInput, permission)
        : Promise.resolve(denyPermission('Claude Code session is not ready.'));
    };
    const query = (this.options.queryFactory ?? sdkQuery)({
      prompt: input,
      options: this.sdkOptions(request, resumeSessionId, executablePath, canUseTool),
    });
    const session: ClaudeCodeSession = {
      sessionId: request.sessionId,
      nativeSessionId: null,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
      query,
      input,
      commands: new Map(),
      pendingApprovals: new Map(),
      eventCounter: 0,
      activeTurnId: null,
      nativeSessionReady,
      closed: false,
    };
    sessionRef.current = session;

    // Begin draining before asking initialization questions. The SDK's system
    // init event carries the durable session UUID that a future process needs
    // for `resume`, and it is emitted on this same async stream.
    void this.consume(session);

    try {
      const initialization = await query.initializationResult();
      const [models, commands, nativeSessionId] = await Promise.all([
        Promise.resolve(mapModels(initialization.models)),
        Promise.resolve(mapCommands(initialization.commands)),
        nativeSessionReady.wait(15_000, 'Claude Code did not confirm a persistent session.'),
      ]);
      if (resumeSessionId !== null && nativeSessionId !== resumeSessionId) {
        throw new AdapterError(
          'unknown_session',
          'Claude Code could not reopen this conversation. Start a new one to continue.',
        );
      }

      session.nativeSessionId = nativeSessionId;
      if (request.modelId === undefined && session.modelId === null) {
        session.modelId = models.find((model) => model.isDefault)?.id ?? null;
      }
      for (const command of commands) session.commands.set(command.id, command);
      this.sessions.set(session.sessionId, session);
      return { session, capabilities: CLAUDE_CODE_CAPABILITIES, models, commands };
    } catch (error) {
      session.closed = true;
      input.close();
      query.close();
      this.rejectApprovals(session, 'Claude Code session closed before the decision was made.');
      throw this.toAdapterError(
        error,
        'Exec could not start a Claude Code session in this worktree.',
      );
    }
  }

  private sdkOptions(
    request: CreateSessionRequest,
    resumeSessionId: string | null,
    executablePath: string,
    canUseTool: CanUseTool,
  ): Options {
    return {
      cwd: request.worktreePath,
      ...(request.modelId ? { model: request.modelId } : {}),
      ...(resumeSessionId ? { resume: resumeSessionId } : {}),
      persistSession: true,
      includePartialMessages: true,
      permissionMode: 'default',
      canUseTool,
      pathToClaudeCodeExecutable: executablePath,
      // Preserve Claude Code's own coding behavior. Exec does not append a
      // product prompt, memory, or orchestration instructions.
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      // The SDK otherwise inherits the entire desktop environment. Keeping an
      // explicit base prevents unrelated desktop secrets from crossing into a
      // vendor child. T7 will inject a selected API key from the OS keychain.
      env: this.sdkEnvironment(),
      spawnClaudeCodeProcess: (spawnOptions) => {
        const spawnFn = this.options.spawnFn ?? spawn;
        return spawnFn(spawnOptions.command, spawnOptions.args, {
          cwd: spawnOptions.cwd,
          env: { ...this.sdkEnvironment(), ...(spawnOptions.env ?? {}) },
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: false,
        }) as ReturnType<NonNullable<Options['spawnClaudeCodeProcess']>>;
      },
    };
  }

  /** The API key reaches only Claude Code's child, never a sibling harness. */
  private sdkEnvironment(): Record<string, string> {
    const environment = allowlistedEnvironment();
    if (this.options.apiKey) environment.ANTHROPIC_API_KEY = this.options.apiKey;
    return environment;
  }

  async send(session: AdapterSession, exactText: string): Promise<void> {
    const bound = this.require(session);
    const turnId = this.nextEventId(bound, 'turn');
    bound.activeTurnId = turnId;
    this.emit(bound, `${turnId}:started`, {
      kind: 'turn',
      nativeTurnId: turnId,
      status: 'started',
    });
    this.emit(bound, `${turnId}:working`, { kind: 'phase_changed', phase: 'working' });
    try {
      bound.input.push(userMessage(exactText));
    } catch (error) {
      bound.activeTurnId = null;
      throw this.toAdapterError(error, 'Claude Code could not start that task.');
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
      throw new AdapterError(
        'unsupported_capability',
        'That Claude Code command is no longer available.',
      );
    }
    const exact =
      argumentText === undefined || argumentText === ''
        ? native.slash
        : `${native.slash} ${argumentText}`;
    await this.send(bound, exact);
  }

  async respond(
    session: AdapterSession,
    nativeRequestId: string,
    response: Record<string, unknown>,
  ): Promise<void> {
    const bound = this.require(session);
    const pending = bound.pendingApprovals.get(nativeRequestId);
    if (!pending) return;
    bound.pendingApprovals.delete(nativeRequestId);
    pending.signal.removeEventListener('abort', pending.abort);
    if (response.allow === true || response.decision === 'allow_once') {
      pending.resolve({ behavior: 'allow', decisionClassification: 'user_temporary' });
      return;
    }
    pending.resolve({
      behavior: 'deny',
      message: 'The user did not allow this action.',
      decisionClassification: 'user_reject',
    });
  }

  async interrupt(session: AdapterSession): Promise<void> {
    const bound = this.require(session);
    try {
      await bound.query.interrupt();
    } catch (error) {
      throw this.toAdapterError(error, 'Claude Code could not stop the current task.');
    }
  }

  async close(session: AdapterSession): Promise<void> {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed) return;
    bound.closed = true;
    this.sessions.delete(bound.sessionId);
    this.rejectApprovals(bound, 'Claude Code session closed before the decision was made.');
    bound.input.close();
    bound.query.close();
  }

  async probeConfiguration(targetId: string): Promise<HarnessConfigurationTarget> {
    const detection = await (this.options.detectFn ?? detectClaudeCode)({
      executablePath: this.options.executablePath,
      findExecutable: this.options.findExecutable,
    });
    const target = claudeCodeConfigurationTargets(detection).find(
      (candidate) => candidate.id === targetId,
    );
    if (!target)
      throw new AdapterError('invalid_request', 'That Claude Code setting is not available.');
    return target;
  }

  // --- native events --------------------------------------------------------

  private async consume(session: ClaudeCodeSession): Promise<void> {
    try {
      for await (const message of session.query) {
        this.onMessage(session, message);
      }
      this.onStreamClosed(session);
    } catch (error) {
      this.onStreamFailure(session, error);
    }
  }

  private onMessage(session: ClaudeCodeSession, message: SDKMessage): void {
    if (message.type === 'system' && message.subtype === CLAUDE_SYSTEM_EVENT.init) {
      if (typeof message.session_id === 'string' && message.session_id !== '') {
        session.nativeSessionReady.resolve(message.session_id);
      }
      if (typeof message.model === 'string' && message.model !== '') {
        session.modelId = message.model;
      }
      return;
    }

    if (message.type === 'stream_event') {
      const event = message.event as unknown as Record<string, unknown>;
      const delta = asObject(event.delta);
      if (
        event.type === 'content_block_delta' &&
        delta?.type === 'text_delta' &&
        typeof delta.text === 'string'
      ) {
        this.emit(session, this.nextEventId(session, `delta:${String(message.uuid)}`), {
          kind: 'message_delta',
          itemId: String(message.uuid),
          text: delta.text,
        });
      }
      return;
    }

    if (message.type === 'assistant') {
      this.onAssistantMessage(session, message as unknown as Record<string, unknown>);
      return;
    }

    if (message.type === 'user') {
      this.onToolResult(session, message as unknown as Record<string, unknown>);
      return;
    }

    if (message.type === 'result') {
      this.onResult(session, message as unknown as Record<string, unknown>);
      return;
    }

    if (message.type === 'system') {
      const system = message as unknown as Record<string, unknown>;
      if (
        system.subtype === CLAUDE_SYSTEM_EVENT.commandsChanged &&
        Array.isArray(system.commands)
      ) {
        const commands = mapCommands(system.commands as SlashCommand[]);
        session.commands.clear();
        for (const command of commands) session.commands.set(command.id, command);
        this.emit(session, this.nextEventId(session, 'commands-changed'), {
          kind: 'commands_changed',
          commands,
        });
      }
      if (system.subtype === CLAUDE_SYSTEM_EVENT.sessionStateChanged) {
        const phase =
          system.state === 'idle'
            ? 'idle'
            : system.state === 'requires_action'
              ? 'waiting'
              : 'working';
        this.emit(session, this.nextEventId(session, `phase:${phase}`), {
          kind: 'phase_changed',
          phase,
        });
      }
    }
  }

  private onAssistantMessage(session: ClaudeCodeSession, message: Record<string, unknown>): void {
    const itemId = typeof message.uuid === 'string' ? message.uuid : null;
    if (!itemId) return;
    const native = asObject(message.message);
    const content = Array.isArray(native?.content) ? native.content : [];
    const text = content
      .map((block) => asObject(block))
      .filter(
        (block): block is Record<string, unknown> =>
          block !== null && block.type === 'text' && typeof block.text === 'string',
      )
      .map((block) => block.text as string)
      .join('');
    if (text !== '') {
      this.emit(session, `message:${itemId}:completed`, {
        kind: 'message_completed',
        itemId,
        text,
      });
    }
    for (const block of content.map((value) => asObject(value))) {
      if (!block || block.type !== 'tool_use' || typeof block.id !== 'string') continue;
      const name = typeof block.name === 'string' ? block.name : 'Claude tool';
      this.emit(session, `tool:${block.id}:started`, {
        kind: 'activity',
        itemId: block.id,
        label: name,
        status: 'started',
      });
    }
  }

  private onToolResult(session: ClaudeCodeSession, message: Record<string, unknown>): void {
    const native = asObject(message.message);
    const content = Array.isArray(native?.content) ? native.content : [];
    for (const block of content.map((value) => asObject(value))) {
      if (!block || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      this.emit(session, `tool:${block.tool_use_id}:completed`, {
        kind: 'activity',
        itemId: block.tool_use_id,
        label: 'Claude tool',
        status: block.is_error === true ? 'failed' : 'succeeded',
      });
    }
  }

  private onResult(session: ClaudeCodeSession, message: Record<string, unknown>): void {
    const turnId = session.activeTurnId;
    const failed = message.is_error === true;
    if (turnId) {
      this.emit(session, `${turnId}:${failed ? 'failed' : 'completed'}`, {
        kind: 'turn',
        nativeTurnId: turnId,
        status: failed ? 'failed' : 'completed',
      });
      session.activeTurnId = null;
    }
    if (failed) {
      this.emit(session, this.nextEventId(session, 'result-error'), {
        kind: 'error',
        failure: {
          code: 'native_protocol_error',
          message: 'Claude Code could not complete this task.',
          retryable: true,
        },
      });
    }
    this.emit(session, this.nextEventId(session, 'phase-idle'), {
      kind: 'phase_changed',
      phase: failed ? 'failed' : 'idle',
    });
    const usage = asObject(message.usage);
    if (usage) {
      const inputTokens = numberValue(usage.input_tokens);
      const outputTokens = numberValue(usage.output_tokens);
      const cachedReadTokens = numberValue(usage.cache_read_input_tokens);
      if (
        inputTokens !== undefined ||
        outputTokens !== undefined ||
        cachedReadTokens !== undefined
      ) {
        this.emit(session, this.nextEventId(session, 'usage'), {
          kind: 'usage',
          inputTokens,
          outputTokens,
          cachedReadTokens,
        });
      }
    }
  }

  private onPermissionRequest(
    session: ClaudeCodeSession,
    toolName: string,
    _toolInput: Record<string, unknown>,
    permission: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
    if (session.closed) return Promise.resolve(denyPermission('Claude Code session is closed.'));
    const nativeRequestId = `approval:${permission.requestId}`;
    return new Promise<PermissionResult>((resolve) => {
      const abort = () => {
        if (!session.pendingApprovals.delete(nativeRequestId)) return;
        resolve(denyPermission('Claude Code stopped before the decision was made.'));
      };
      permission.signal.addEventListener('abort', abort, { once: true });
      session.pendingApprovals.set(nativeRequestId, { resolve, signal: permission.signal, abort });
      this.emit(session, nativeRequestId, {
        kind: 'approval_request',
        nativeRequestId,
        title: permission.title ?? `Allow ${toolName}?`,
        summary: permission.description ?? 'Claude Code needs your permission to continue.',
        options: [
          { id: 'allow_once', label: 'Allow once', allows: true },
          { id: 'deny', label: "Don't allow", allows: false },
        ],
      });
    });
  }

  private onStreamClosed(session: ClaudeCodeSession): void {
    if (session.closed) return;
    this.onStreamFailure(session, new Error('the Claude Code process ended'));
  }

  private onStreamFailure(session: ClaudeCodeSession, error: unknown): void {
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session.sessionId);
    session.nativeSessionReady.reject(error);
    this.rejectApprovals(session, 'Claude Code stopped before the decision was made.');
    this.log(`session ${session.sessionId} ended: ${describe(error)}`);
    this.emit(session, this.nextEventId(session, 'closed'), {
      kind: 'error',
      failure: {
        code: 'native_protocol_error',
        message: 'Claude Code stopped unexpectedly. Send your task again to restart it.',
        retryable: true,
      },
    });
    this.emit(session, this.nextEventId(session, 'phase-failed'), {
      kind: 'phase_changed',
      phase: 'failed',
    });
  }

  private rejectApprovals(session: ClaudeCodeSession, message: string): void {
    for (const [, pending] of session.pendingApprovals) {
      pending.signal.removeEventListener('abort', pending.abort);
      pending.resolve(denyPermission(message));
    }
    session.pendingApprovals.clear();
  }

  private require(session: AdapterSession): ClaudeCodeSession {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed) {
      throw new AdapterError(
        'unknown_session',
        'This conversation is no longer connected to Claude Code.',
        true,
      );
    }
    return bound;
  }

  private async resolveExecutable(): Promise<string | undefined> {
    return (
      this.options.executablePath ??
      (await (this.options.findExecutable ?? findExecutableOnPath)('claude'))
    );
  }

  private emit(session: ClaudeCodeSession, eventId: string, event: HarnessEvent): void {
    this.options.emit(session.sessionId, { eventId: `${session.sessionId}:${eventId}`, event });
  }

  private nextEventId(session: ClaudeCodeSession, prefix: string): string {
    session.eventCounter += 1;
    return `${prefix}:${session.eventCounter}`;
  }

  private toAdapterError(error: unknown, fallback: string): AdapterError {
    if (error instanceof AdapterError) return error;
    this.log(`native failure: ${describe(error)}`);
    return new AdapterError('native_protocol_error', fallback, true);
  }

  private log(message: string): void {
    process.stderr.write(`[${CLAUDE_CODE_HARNESS_ID}] ${message}\n`);
  }
}

function mapModels(models: readonly ModelInfo[]): HarnessModel[] {
  return models.map((model, index) => ({
    id: model.value,
    displayName: model.displayName,
    isDefault: index === 0,
    ...(model.description ? { description: model.description } : {}),
  }));
}

function mapCommands(commands: readonly SlashCommand[]): HarnessCommand[] {
  return commands.map((command) => ({
    id: `claude:${command.name}`,
    slash: `/${command.name}`,
    title: `/${command.name}`,
    ...(command.description ? { description: command.description } : {}),
    ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
    executable: true,
  }));
}

function userMessage(text: string): SDKUserMessage {
  return {
    type: 'user',
    message: { role: 'user', content: text },
    parent_tool_use_id: null,
    origin: { kind: 'human' },
  };
}

function denyPermission(message: string): PermissionResult {
  return { behavior: 'deny', message, decisionClassification: 'user_reject' };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** An async input stream with explicit close semantics for the SDK session. */
class AsyncInputQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private ended = false;

  push(value: T): void {
    if (this.ended) throw new Error('the Claude Agent input stream is closed');
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value, done: false });
    else this.values.push(value);
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined as T, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        const value = this.values.shift();
        if (value !== undefined) return Promise.resolve({ value, done: false });
        if (this.ended) return Promise.resolve({ value: undefined as T, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

class Deferred<T> {
  private settled = false;
  private readonly promise: Promise<T>;
  private resolvePromise!: (value: T) => void;
  private rejectPromise!: (error: unknown) => void;

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolvePromise = resolve;
      this.rejectPromise = reject;
    });
  }

  resolve(value: T): void {
    if (this.settled) return;
    this.settled = true;
    this.resolvePromise(value);
  }

  reject(error: unknown): void {
    if (this.settled) return;
    this.settled = true;
    this.rejectPromise(error);
  }

  wait(timeoutMs: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      void this.promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }
}
