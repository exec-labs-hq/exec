/**
 * Claude Agent SDK pack.
 *
 * A conversation owns one persistent SDK query with streaming input. Exec does
 * not script the Claude terminal UI, synthesize a system prompt, or decide tool
 * permissions. It forwards exact user text, renders native events, and returns
 * only a user's explicit approval to `canUseTool`.
 */

import { delegationRefsBlocks } from '../../delegationRefs.js';
import { attachClaudeCustomMcp, usesPrivateClaudeMcp } from './customMcp.js';

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  type CanUseTool,
  type EffortLevel,
  type ModelInfo,
  type Options,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  type SlashCommand,
} from '@anthropic-ai/claude-agent-sdk';

import { AdapterError, AdapterStartupCleanupError } from '../../adapter.js';
import { newEventEpoch } from '../../eventEpoch.js';
import { noteUnknownVendorEvent } from '../../unknownVendorEvent.js';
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
import { allowlistedEnvironment, type SpawnFn } from '../../transport/childProcessChannel.js';
import { sessionEnvironmentForChild } from '../../transport/sessionEnvironment.js';
import {
  execMcpChildEnvironment,
  type ExecMcpServer,
  browserToolDeveloperInstructions,
  claudeMcpServers,
} from '../../mcp/execMcpServer.js';
import { execMcpForSession } from '../../mcp/execMcpForSession.js';
import { attachClaudeCanvasMcp } from './canvasMcp.js';
import { ClaudeCanvasOwner } from './canvasOwner.js';
import { CLAUDE_CODE_CAPABILITIES, CLAUDE_CODE_TOOL_FREE_CAPABILITIES } from './capabilities.js';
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
import {
  inlinePreparedBlocks,
  itemUpsert,
  persistPreparedArtifacts,
  prepareJsonBlock,
  prepareTextBlock,
  storableToolOutputRelation,
  type ArtifactContentClient,
  TranscriptEmitter,
} from '../../transcriptV2.js';
import { deliveryClassForEvent } from '../../rateTrace.js';
import { reasoningUpsert } from '../../reasoning.js';
import {
  claudeReasoningBlocks,
  claudeStreamReasoning,
  newClaudeReasoningTracker,
  type ClaudeReasoningTracker,
} from './reasoning.js';
import { classifyVendorFailure } from '../../vendorErrorMessage.js';

/** Minimal seam over the SDK's `query` export, injected for fixture tests. */
export type ClaudeQueryFactory = (params: {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options?: Options;
}) => Query;

export interface ClaudeCodeAdapterOptions {
  readonly emit: AdapterEventSink;
  readonly emitV2?: FlowControlledAdapterEventSink;
  readonly content?: ArtifactContentClient;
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
  query: Query | null;
  readonly execMcp: ExecMcpServer | null | undefined;
  readonly privateDiagnostics?: true;
  readonly processOwner?: ClaudeCanvasOwner;
  readonly input: AsyncInputQueue<SDKUserMessage>;
  readonly commands: Map<string, HarnessCommand>;
  readonly pendingApprovals: Map<string, PendingApproval>;
  readonly toolSnapshots: Map<string, { name: string; input: unknown }>;
  readonly reasoning: ClaudeReasoningTracker;
  eventCounter: number;
  /** Unique per opened session, so counter-numbered ids never repeat across runs. */
  readonly eventEpoch: string;
  activeTurnId: string | null;
  activeExecTurnId: string | null;
  pendingTurnError: string | null;
  modelId: string | null;
  /** The effort this session is on, so an unchanged choice costs no round trip. */
  effort: string | null;
  /** Resolves after the SDK confirms a native session, including ephemeral ones. */
  closed: boolean;
  readonly transcriptProtocol: 'v1' | 'v2';
  readonly toolFree: boolean;
}

export class ClaudeCodeAdapter implements HarnessAdapter {
  readonly supportsToolFreeOutput = true as const;
  readonly harnessId = CLAUDE_CODE_HARNESS_ID;
  readonly adapterVersion = CLAUDE_CODE_ADAPTER_VERSION;
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;

  private readonly sessions = new Map<string, ClaudeCodeSession>();

  private readonly transcript: TranscriptEmitter;

  constructor(private readonly options: ClaudeCodeAdapterOptions) {
    this.transcript = new TranscriptEmitter(options.emit, options.emitV2);
  }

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
    const execMcp = execMcpForSession(request, CLAUDE_CODE_HARNESS_ID);
    const privateMcp = usesPrivateClaudeMcp(request, execMcp);
    const executablePath = await this.resolveExecutable();
    if (!executablePath) {
      throw new AdapterError(
        'not_installed',
        'Install the Claude command line tool to use Claude Code in Exec.',
      );
    }

    const input = new AsyncInputQueue<SDKUserMessage>();
    // Claude Code only emits its `init` event once the first prompt arrives, so a
    // session that has not been prompted yet cannot announce its own identity.
    // Resume names it already; a new conversation is given one up front.
    const nativeSessionId = resumeSessionId
      ?? (request.sessionMode === 'tool_free_output' ? null : randomUUID());
    // The SDK receives `canUseTool` while the query is being created, before
    // the session object can exist. Keep a tiny, explicit holder so an unusual
    // synchronous SDK callback is denied rather than touching a temporal-dead-
    // zone binding or accidentally being allowed.
    const sessionRef: { current: ClaudeCodeSession | null } = { current: null };
    const canUseTool: CanUseTool = (toolName, toolInput, permission) => {
      if (request.sessionMode === 'tool_free_output') {
        return Promise.resolve(denyPermission('Private lesson writers have no tools.'));
      }
      const active = sessionRef.current;
      return active
        ? this.onPermissionRequest(active, toolName, toolInput, permission)
        : Promise.resolve(denyPermission('Claude Code session is not ready.'));
    };
    const processOwner = execMcp?.canvasOnly || privateMcp
      ? new ClaudeCanvasOwner(privateMcp ? 'custom' : 'canvas') : undefined;
    const session: ClaudeCodeSession = {
      sessionId: request.sessionId,
      bindingGeneration: request.bindingGeneration,
      nativeSessionId,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
      effort: null,
      query: null,
      execMcp,
      ...(privateMcp ? { privateDiagnostics: true as const } : {}),
      ...(processOwner ? { processOwner } : {}),
      input,
      commands: new Map(),
      pendingApprovals: new Map(),
      toolSnapshots: new Map(),
      reasoning: newClaudeReasoningTracker(),
      eventCounter: 0,
      eventEpoch: newEventEpoch(),
      activeTurnId: null,
      activeExecTurnId: null,
      pendingTurnError: null,
      closed: false,
      transcriptProtocol: request.transcriptProtocol ?? 'v1',
      ...(request.filePolicy ? { filePolicy: request.filePolicy } : {}),
      toolFree: request.sessionMode === 'tool_free_output',
    };
    if (processOwner) {
      if (this.sessions.has(session.sessionId)) {
        throw new AdapterError('invalid_request', 'This Claude Code conversation is already connecting or connected.', true);
      }
      this.sessions.set(session.sessionId, session);
    }
    try {
      const initialize = async (): Promise<AdapterSessionReady> => {
        // The Claude SDK loads with the first Claude session, never during detection.
        const query = (this.options.queryFactory ?? (await import('@anthropic-ai/claude-agent-sdk')).query)({
          prompt: input,
          options: this.sdkOptions(request, resumeSessionId, nativeSessionId, executablePath, canUseTool, execMcp, processOwner),
        });
        session.query = query;
        processOwner?.attachQuery(query);
        sessionRef.current = session;
        // Drain before control requests so the SDK init event can confirm identity.
        void this.consume(session, query);
        const initialization = await query.initializationResult();
        if (execMcp?.canvasOnly) await attachClaudeCanvasMcp(query, execMcp);
        else if (privateMcp) await attachClaudeCustomMcp(query, request, execMcp);
        const [models, commands] = await Promise.all([
          Promise.resolve(mapModels(initialization.models, await persistedEffortLevel())),
          Promise.resolve(request.sessionMode === 'tool_free_output' ? [] : mapCommands(initialization.commands)),
        ]);
        if (request.modelId === undefined && session.modelId === null) {
          session.modelId = models.find((model) => model.isDefault)?.id ?? null;
        }
        for (const command of commands) session.commands.set(command.id, command);
        if (processOwner && session.closed) {
          throw new AdapterError('native_protocol_error', 'Claude Code stopped while this conversation was connecting.', true);
        }
        this.sessions.set(session.sessionId, session);
        return {
          session,
          capabilities: request.sessionMode === 'tool_free_output'
            ? CLAUDE_CODE_TOOL_FREE_CAPABILITIES
            : CLAUDE_CODE_CAPABILITIES,
          models,
          commands,
        };
      };
      return processOwner ? await processOwner.setup(initialize) : await initialize();
    } catch (error) {
      session.closed = true;
      input.close();
      session.toolSnapshots.clear();
      this.rejectApprovals(session, 'Claude Code session closed before the decision was made.');
      if (processOwner) {
        const cleanupAttempt = processOwner.close();
        try { await cleanupAttempt; }
        catch {
          throw new AdapterStartupCleanupError(
            'Exec could not finish closing this Claude Code conversation.', session, cleanupAttempt,
          );
        }
        session.query = null;
        if (this.sessions.get(session.sessionId) === session) this.sessions.delete(session.sessionId);
      } else {
        session.query?.close();
      }
      if (privateMcp) throw new AdapterError(
        'native_protocol_error', 'Claude Code could not connect the configured tools. Check their settings and try again.', true,
      );
      throw this.toAdapterError(
        error,
        'Exec could not start a Claude Code session in this worktree.',
        execMcp,
      );
    }
  }

  private sdkOptions(
    request: CreateSessionRequest,
    resumeSessionId: string | null,
    nativeSessionId: string | null,
    executablePath: string,
    canUseTool: CanUseTool,
    execMcp: ExecMcpServer | null | undefined,
    processOwner?: ClaudeCanvasOwner,
  ): Options {
    const restricted = request.sessionMode === 'tool_free_output';
    const canvas = execMcp?.canvasOnly === true;
    const privateMcp = usesPrivateClaudeMcp(request, execMcp);
    const instructions = restricted ? null : browserToolDeveloperInstructions(execMcp);
    const sessionEnvironment = sessionEnvironmentForChild(request.planningEnvironment);
    return {
      cwd: request.worktreePath,
      ...(privateMcp ? { stderr: () => undefined } : {}),
      ...(request.modelId ? { model: request.modelId } : {}),
      ...(resumeSessionId ? { resume: resumeSessionId } : nativeSessionId ? { sessionId: nativeSessionId } : {}),
      persistSession: !restricted,
      includePartialMessages: true,
      permissionMode: restricted ? 'dontAsk' : 'default',
      canUseTool,
      ...(restricted ? {
        tools: [],
        allowedTools: [],
        mcpServers: {},
        strictMcpConfig: true,
        settingSources: [],
        skills: [],
        plugins: [],
        agents: {},
      } : request.filePolicy === 'read_only' ? {
        disallowedTools: ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'],
      } : {}),
      pathToClaudeCodeExecutable: executablePath,
      // Preserve Claude Code's own coding behavior. When browser MCP is active,
      // append browser tool instructions to the preset.
      systemPrompt: restricted
        ? 'You are a tool-free assistant. Return only the requested answer.'
        : instructions
          ? { type: 'preset', preset: 'claude_code', append: instructions }
          : { type: 'preset', preset: 'claude_code' },
      ...(canvas ? {
        mcpServers: {}, strictMcpConfig: true, settingSources: [], plugins: [],
      } : restricted ? {} : { mcpServers: privateMcp ? {} : claudeMcpServers(execMcp) }),
      // The SDK otherwise inherits the entire desktop environment. Keeping an
      // explicit base prevents unrelated desktop secrets from crossing into a
      // vendor child. T7 will inject a selected API key from the OS keychain.
      env: {
        ...this.sdkEnvironment(restricted || canvas),
        ...(restricted || canvas ? {} : execMcpChildEnvironment(execMcp)),
        ...sessionEnvironment,
        ...(canvas || privateMcp ? { EXEC_MCP_TOKEN: undefined } : {}),
      },
      spawnClaudeCodeProcess: (spawnOptions) => {
        processOwner?.assertSpawnAllowed();
        const spawnFn = this.options.spawnFn ?? spawn;
        const environment = {
          ...this.sdkEnvironment(restricted || canvas),
          ...(restricted || canvas ? {} : execMcpChildEnvironment(execMcp)),
          ...sessionEnvironment,
          ...(spawnOptions.env ?? {}),
        };
        if (canvas || privateMcp) delete environment.EXEC_MCP_TOKEN;
        const child = spawnFn(spawnOptions.command, spawnOptions.args, {
          cwd: spawnOptions.cwd,
          env: environment,
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: false,
        });
        processOwner?.captureChild(child);
        return child as ReturnType<NonNullable<Options['spawnClaudeCodeProcess']>>;
      },
    };
  }

  /** The API key reaches only Claude Code's child, never a sibling harness. */
  private sdkEnvironment(restricted: boolean): Record<string, string> {
    const environment = {
      ...allowlistedEnvironment(),
      ...(restricted ? {} : execMcpChildEnvironment()),
    };
    if (this.options.apiKey) environment.ANTHROPIC_API_KEY = this.options.apiKey;
    return environment;
  }

  async send(
    session: AdapterSession,
    exactText: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    await this.applyEffort(bound, context?.effort);
    bound.activeExecTurnId = context?.execTurnId ?? null;
    bound.pendingTurnError = null;
    const turnId = this.nextEventId(bound, 'turn');
    bound.activeTurnId = turnId;
    await this.emitDurable(bound, `${turnId}:started`, {
      kind: 'turn',
      nativeTurnId: turnId,
      status: 'started',
    });
    this.emit(bound, `${turnId}:working`, { kind: 'phase_changed', phase: 'working' });
    try {
      bound.input.push(userMessage(exactText));
    } catch (error) {
      bound.activeTurnId = null;
      bound.activeExecTurnId = null;
      throw this.toAdapterError(error, 'Claude Code could not start that task.', bound.execMcp, bound.privateDiagnostics);
    }
  }

  /** Queue a boundary user message into a running Claude Code SDK query (`O4.4`). */
  async inject(
    session: AdapterSession,
    exactText: string,
    options?: InjectOptions,
  ): Promise<InjectOutcome> {
    const bound = this.require(session);
    if (bound.activeTurnId === null) {
      return { injected: false, reason: 'no_active_turn' };
    }
    try {
      if (options?.interrupt === true) {
        await bound.query.interrupt();
      }
      bound.input.push(userMessage(exactText));
      return { injected: true };
    } catch (error) {
      throw this.toAdapterError(error, 'Claude Code could not queue the injected message.', bound.execMcp, bound.privateDiagnostics);
    }
  }

  async invokeCommand(
    session: AdapterSession,
    command: HarnessCommand,
    argumentText?: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    if (bound.toolFree) {
      throw new AdapterError('unsupported_capability', 'Private lesson writers cannot run commands.');
    }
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
    await this.send(bound, exact, context);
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
      throw this.toAdapterError(error, 'Claude Code could not stop the current task.', bound.execMcp, bound.privateDiagnostics);
    }
  }

  async close(session: AdapterSession): Promise<void> {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || (bound.closed && !bound.processOwner)) return;
    if (bound !== session) return;
    bound.closed = true;
    bound.activeTurnId = null;
    bound.activeExecTurnId = null;
    if (!bound.processOwner) this.sessions.delete(bound.sessionId);
    this.rejectApprovals(bound, 'Claude Code session closed before the decision was made.');
    bound.toolSnapshots.clear();
    bound.input.close();
    if (bound.processOwner) {
      await bound.processOwner.close();
      bound.query = null;
      if (this.sessions.get(bound.sessionId) === bound) this.sessions.delete(bound.sessionId);
    } else {
      bound.query?.close();
    }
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

  private async consume(session: ClaudeCodeSession, query: Query): Promise<void> {
    try {
      for await (const message of query) {
        await this.onMessage(session, message);
      }
      this.onStreamClosed(session);
    } catch (error) {
      this.onStreamFailure(session, error);
    }
  }

  private async onMessage(session: ClaudeCodeSession, message: SDKMessage): Promise<void> {
    if (message.type === 'system' && message.subtype === CLAUDE_SYSTEM_EVENT.init) {
      if (session.nativeSessionId !== null && message.session_id !== session.nativeSessionId) {
        // A different native conversation than the one this binding owns is never accepted.
        this.onStreamFailure(session, new Error('Claude Code opened a different conversation'));
        session.query?.close();
        return;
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
        return;
      }
      const stream = typeof message.parent_tool_use_id === 'string' ? message.parent_tool_use_id : '';
      const reasoning = claudeStreamReasoning(session.reasoning, stream, event);
      if (reasoning.delta) {
        this.emit(session, this.nextEventId(session, `reasoning:${reasoning.delta.itemId}`), reasoning.delta);
      }
      if (reasoning.handled) return;
      this.noteUnknownVendorNotification(event.type);
      return;
    }

    if (message.type === 'assistant') {
      await this.onAssistantMessage(session, message as unknown as Record<string, unknown>);
      return;
    }

    if (message.type === 'user') {
      await this.onToolResult(session, message as unknown as Record<string, unknown>);
      return;
    }

    if (message.type === 'result') {
      await this.onResult(session, message as unknown as Record<string, unknown>);
      return;
    }

    if (message.type === 'system') {
      const system = message as unknown as Record<string, unknown>;
      let handled = false;
      if (
        system.subtype === CLAUDE_SYSTEM_EVENT.commandsChanged &&
        Array.isArray(system.commands)
      ) {
        if (session.toolFree) return;
        handled = true;
        const commands = mapCommands(system.commands as SlashCommand[]);
        session.commands.clear();
        for (const command of commands) session.commands.set(command.id, command);
        this.emit(session, this.nextEventId(session, 'commands-changed'), {
          kind: 'commands_changed',
          commands,
        });
      }
      if (system.subtype === CLAUDE_SYSTEM_EVENT.sessionStateChanged) {
        handled = true;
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
      if (!handled) this.noteUnknownVendorNotification(system.subtype);
      return;
    }

    this.noteUnknownVendorNotification(message.type);
  }

  private async onAssistantMessage(session: ClaudeCodeSession, message: Record<string, unknown>): Promise<void> {
    const itemId = typeof message.uuid === 'string' ? message.uuid : null;
    const parentCanonicalKey = typeof message.parent_tool_use_id === 'string'
      ? `tool/${message.parent_tool_use_id}`
      : undefined;
    const native = asObject(message.message);
    const content = Array.isArray(native?.content) ? native.content : [];
    const messageId = typeof native?.id === 'string' && native.id !== '' ? native.id : null;
    // Saved thinking supersedes its live deltas. Only a v2 transcript has a durable item.
    // Counted before the uuid guard below, so a block that is skipped still holds its index.
    const thinking = claudeReasoningBlocks(session.reasoning, messageId, content);
    if (!itemId) return;
    if (session.transcriptProtocol === 'v2') {
      for (const block of thinking) {
        const canonicalKey = `reasoning/${block.itemId}`;
        const upsert = reasoningUpsert({
          canonicalKey, nativeItemId: block.itemId, text: block.text, parentCanonicalKey,
        });
        if (upsert) await this.emitDurable(session, `upsert:${canonicalKey}:1`, upsert);
      }
    }
    const text = content
      .map((block) => asObject(block))
      .filter(
        (block): block is Record<string, unknown> =>
          block !== null && block.type === 'text' && typeof block.text === 'string',
      )
      .map((block) => block.text as string)
      .join('');
    if (
      message.is_api_error_message === true
      || (native?.model === '<synthetic>' && typeof message.error === 'string')
    ) {
      session.pendingTurnError = text || String(message.error ?? '');
      return;
    }
    if (text !== '') {
      if (session.transcriptProtocol === 'v2') {
        const prepared = [prepareTextBlock('text', 'assistant.text', text, 1)];
        await this.emitDurable(session, `upsert:message/${itemId}:1`, itemUpsert({
          canonicalKey: `message/${itemId}`,
          nativeItemId: itemId,
          parentCanonicalKey,
          revision: 1,
          semanticType: 'assistant.message',
          normalizedStatus: 'succeeded',
          blocks: inlinePreparedBlocks(`message/${itemId}`, prepared),
        }));
        await persistPreparedArtifacts(
          this.options.content,
          session,
          session.activeExecTurnId,
          `message/${itemId}`,
          prepared,
        );
      } else {
        await this.emitDurable(session, `message:${itemId}:completed`, {
          kind: 'message_completed', itemId, text,
        });
      }
    }
    for (const block of content.map((value) => asObject(value))) {
      if (!block || block.type !== 'tool_use' || typeof block.id !== 'string') continue;
      const name = typeof block.name === 'string' ? block.name : 'Claude tool';
      session.toolSnapshots.set(block.id, { name, input: block.input ?? {} });
      if (session.transcriptProtocol === 'v2') {
        const prepared = [prepareJsonBlock('input', 'tool.input', block.input ?? {}, 0, 0, 'Input')];
        await this.emitDurable(session, `upsert:tool/${block.id}:0`, itemUpsert({
          canonicalKey: `tool/${block.id}`,
          nativeItemId: block.id,
          parentCanonicalKey,
          revision: 0,
          semanticType: 'tool.call',
          title: name,
          normalizedStatus: 'working',
          blocks: inlinePreparedBlocks(`tool/${block.id}`, prepared),
        }));
        await persistPreparedArtifacts(
          this.options.content,
          session,
          session.activeExecTurnId,
          `tool/${block.id}`,
          prepared,
        );
      } else {
        await this.emitDurable(session, `tool:${block.id}:started`, {
          kind: 'activity', itemId: block.id, label: name, status: 'started',
        });
      }
    }
  }

  private async onToolResult(session: ClaudeCodeSession, message: Record<string, unknown>): Promise<void> {
    const native = asObject(message.message);
    const content = Array.isArray(native?.content) ? native.content : [];
    for (const block of content.map((value) => asObject(value))) {
      if (!block || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const snapshot = session.toolSnapshots.get(block.tool_use_id);
      try {
        if (session.transcriptProtocol === 'v2') {
          const prepared = [
            prepareJsonBlock('input', 'tool.input', snapshot?.input ?? {}, 1, 0, 'Input'),
            prepareJsonBlock(
              'output',
              'tool.output',
              block.content ?? null,
              1,
              1,
              'Output',
              storableToolOutputRelation(snapshot?.name),
            ),
            ...(block.is_error === true ? [] : delegationRefsBlocks(snapshot?.name, block.content, 1)),
          ];
          await this.emitDurable(session, `upsert:tool/${block.tool_use_id}:1`, itemUpsert({
            canonicalKey: `tool/${block.tool_use_id}`,
            nativeItemId: block.tool_use_id,
            revision: 1,
            semanticType: 'tool.call',
            title: snapshot?.name ?? 'Claude tool',
            normalizedStatus: block.is_error === true ? 'failed' : 'succeeded',
            blocks: inlinePreparedBlocks(`tool/${block.tool_use_id}`, prepared),
          }));
          await persistPreparedArtifacts(
            this.options.content,
            session,
            session.activeExecTurnId,
            `tool/${block.tool_use_id}`,
            prepared,
          );
        } else {
          await this.emitDurable(session, `tool:${block.tool_use_id}:completed`, {
            kind: 'activity', itemId: block.tool_use_id, label: snapshot?.name ?? 'Claude tool',
            status: block.is_error === true ? 'failed' : 'succeeded',
          });
        }
      } finally {
        session.toolSnapshots.delete(block.tool_use_id);
      }
    }
  }

  private async onResult(session: ClaudeCodeSession, message: Record<string, unknown>): Promise<void> {
    const turnId = session.activeTurnId;
    const failed = message.is_error === true;
    if (failed) {
      const rawError = typeof message.result === 'string' && message.result.trim() !== ''
        ? message.result
        : Array.isArray(message.errors)
          ? message.errors.filter((entry): entry is string => typeof entry === 'string').join('; ')
          : session.pendingTurnError ?? '';
      session.pendingTurnError = null;
      const rawClassified = classifyVendorFailure(rawError, 'Claude Code', 'Claude Code could not complete this task.');
      const classified = session.execMcp?.canvasOnly
        || (session.privateDiagnostics && rawClassified.code === 'native_protocol_error')
        ? { code: 'native_protocol_error' as const, message: 'Claude Code could not complete this task.', retryable: true }
        : rawClassified;
      await this.emitDurable(session, this.nextEventId(session, 'result-error'), {
        kind: 'error',
        failure: classified,
      });
    }
    if (turnId) {
      await this.emitDurable(session, `${turnId}:${failed ? 'failed' : 'completed'}`, {
        kind: 'turn',
        nativeTurnId: turnId,
        status: failed ? 'failed' : 'completed',
      });
      session.activeTurnId = null;
      session.activeExecTurnId = null;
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
          scope: 'turn',
          aggregation: 'incremental',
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
    if (
      session.filePolicy === 'read_only'
      && ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(toolName)
    ) {
      return Promise.resolve(denyPermission('Read-only workers cannot modify files.'));
    }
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
    session.activeTurnId = null;
    session.activeExecTurnId = null;
    if (!session.processOwner) this.sessions.delete(session.sessionId);
    this.rejectApprovals(session, 'Claude Code stopped before the decision was made.');
    session.toolSnapshots.clear();
    this.log(session.privateDiagnostics ? 'Claude Code stopped.' : session.execMcp?.canvasOnly ? 'Canvas Claude Code stopped.' : `session ${session.sessionId} ended: ${describe(error)}`);
    this.emit(session, this.nextEventId(session, 'closed'), {
      kind: 'error',
      failure: {
        code: 'native_protocol_error',
        message: 'Claude Code stopped unexpectedly. Send your task again to restart it.',
        retryable: true,
      },
    }, undefined, 'stream_error');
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

  /**
   * Move Claude Code's effort to the one chosen for this turn.
   *
   * `applyFlagSettings` is the SDK's live control channel in streaming input
   * mode, and its own documentation says `effortLevel` accepts `max` there as a
   * session-scoped value that is never written to a settings file. So this
   * changes the running session and touches nothing on disk.
   *
   * A refusal is logged, never fatal: the task still runs, at the effort the
   * session was already on, which beats refusing to send someone's message
   * because a dial would not move.
   */
  private async applyEffort(session: ClaudeCodeSession, effort: string | undefined): Promise<void> {
    if (!effort || effort === session.effort) return;
    const query = session.query;
    if (!query) return;
    try {
      await query.applyFlagSettings({ effortLevel: effort as EffortLevel });
      session.effort = effort;
    } catch (error) {
      this.log(session.privateDiagnostics ? 'Claude Code could not change effort.' : session.execMcp?.canvasOnly ? 'Canvas Claude Code could not change effort.'
        : `applyFlagSettings(effortLevel) failed: ${describe(error)}`);
    }
  }

  private require(session: AdapterSession): ClaudeCodeSession & { query: Query } {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed || !hasQuery(bound)) {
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

  private emit(
    session: ClaudeCodeSession,
    eventId: string,
    event: HarnessEvent,
    runtime?: AdapterEvent['runtime'],
    bindingExit?: AdapterEvent['bindingExit'],
  ): void {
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
    if (deliveryClassForEvent(event) === 'transient') this.transcript.transient(session, adapterEvent);
    else if (['phase_changed', 'commands_changed', 'models_changed', 'usage'].includes(event.kind)) {
      this.transcript.coalesced(session, adapterEvent);
    } else {
      void this.transcript.durable(session, adapterEvent).catch(() => undefined);
    }
  }

  private emitDurable(
    session: ClaudeCodeSession,
    eventId: string,
    event: HarnessEvent,
  ): Promise<void> {
    return this.transcript.durable(session, {
      eventId: `${session.sessionId}:${eventId}`,
      bindingGeneration: session.bindingGeneration,
      event,
    });
  }

  private nextEventId(session: ClaudeCodeSession, prefix: string): string {
    session.eventCounter += 1;
    return `${prefix}:${session.eventEpoch}:${session.eventCounter}`;
  }

  private noteUnknownVendorNotification(type: unknown): void {
    noteUnknownVendorEvent(this.harnessId, 'vendor_notification', type);
  }

  private toAdapterError(error: unknown, fallback: string, server?: ExecMcpServer | null, privateDiagnostics = false): AdapterError {
    if (server?.canvasOnly || privateDiagnostics) {
      return new AdapterError(error instanceof AdapterError ? error.code : 'native_protocol_error', fallback,
        error instanceof AdapterError ? error.retryable : true);
    }
    if (error instanceof AdapterError) return error;
    this.log(`native failure: ${describe(error)}`);
    return new AdapterError('native_protocol_error', fallback, true);
  }

  private log(message: string): void {
    process.stderr.write(`[${CLAUDE_CODE_HARNESS_ID}] ${message}\n`);
  }
}

function mapModels(models: readonly ModelInfo[], persisted: string | null): HarnessModel[] {
  return models.map((model, index) => {
    // Reported per model by the SDK (`ModelInfo.supportedEffortLevels`), so a
    // model that has no dial, or one that gains a rung in a later Claude Code,
    // is right without an Exec release.
    const efforts = model.supportsEffort === false ? [] : model.supportedEffortLevels ?? [];
    // This person's own setting first, then Claude's documented default
    // ("`'high'` - Deep reasoning (default)"). Showing `high` over a settings
    // file that says `low` would both misreport the session and, now that the
    // rung is really sent, quietly buy a stronger one than they configured.
    const declared: readonly string[] = efforts;
    const defaultEffort = persisted !== null && declared.includes(persisted)
      ? persisted
      : efforts.includes('high') ? 'high' : undefined;
    return {
      id: model.value,
      displayName: model.displayName,
      isDefault: index === 0,
      ...(model.description ? { description: model.description } : {}),
      ...(efforts.length > 0 ? { efforts: efforts.map((effort) => ({ id: effort })) } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    };
  });
}

/**
 * The effort level this person has persisted for Claude Code, if any.
 *
 * `Settings.effortLevel` in `~/.claude/settings.json` - the same vendor-owned
 * file Exec already points at for configuration, and the same field Claude's
 * own `/effort` writes. Only that one field is read; nothing else in the file is
 * parsed into anything, and a missing, unreadable, oversized, or malformed file
 * is simply "no preference recorded" rather than a failure. Credentials live
 * elsewhere and are never touched.
 */
async function persistedEffortLevel(): Promise<string | null> {
  try {
    const path = join(homedir(), '.claude', 'settings.json');
    const raw = await readFile(path, { encoding: 'utf8' });
    if (raw.length > 1_000_000) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const level = (parsed as { effortLevel?: unknown }).effortLevel;
    return typeof level === 'string' && level.length > 0 && level.length <= 64 ? level : null;
  } catch {
    return null;
  }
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

function hasQuery(session: ClaudeCodeSession): session is ClaudeCodeSession & { query: Query } {
  return session.query !== null;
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
