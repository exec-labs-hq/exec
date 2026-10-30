/**
 * The Codex pack.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 * Protocol provenance: `./protocol.ts`.
 *
 * One `codex app-server` child per bound conversation, spoken to over
 * line-delimited JSON-RPC. Codex supports many threads per server, but Exec runs
 * one server per conversation on purpose: a crash then costs one conversation
 * instead of every open one, and the Rust process group can terminate exactly the
 * work the user cancelled.
 *
 * ```text
 *   create()   spawn `codex app-server` in the validated worktree
 *              -> initialize -> initialized -> thread/start { cwd }
 *              -> model/list
 *   send()     turn/start { threadId, input: [{ type: 'text', text }] }
 *              exact user text, byte for byte
 *   events     thread/started, turn/*, item/*, agentMessage/delta, error
 *   approvals  item/{commandExecution,fileChange}/requestApproval  (blocking)
 *   interrupt  turn/interrupt { threadId, turnId }
 *   close()    end stdin, then SIGKILL after a grace period
 * ```
 *
 * What this adapter must never do, and does not: call a model, rewrite the user's
 * text, choose a model on the user's behalf, run a tool itself, or answer an
 * approval without the user.
 */

import { customCodexMcp } from '../../mcp/customMcpShapes.js';

import { AdapterError, AdapterStartupCleanupError } from '../../adapter.js';
import { newEventEpoch } from '../../eventEpoch.js';
import { noteUnknownVendorEvent } from '../../unknownVendorEvent.js';
import type { HarnessRuntimeEventDraft } from '../../runtimeEvent.js';
import { sessionEnvironmentForChild } from '../../transport/sessionEnvironment.js';
import {
  execMcpChildEnvironment,
  type ExecMcpServer,
  browserPromptPreamble,
  browserToolDeveloperInstructions,
  codexMcpArgs,
} from '../../mcp/execMcpServer.js';
import { execMcpForSession } from '../../mcp/execMcpForSession.js';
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
import {
  JsonRpcClient,
  JsonRpcError,
  JsonRpcTransportError,
  type JsonObject,
  type JsonRpcChannel,
  type ServerRequest,
} from '../../transport/jsonRpc.js';
import { ChildProcessChannel, type SpawnFn } from '../../transport/childProcessChannel.js';
import {
  CODEX_APPROVAL,
  CODEX_CLIENT_INFO,
  CODEX_DECISION,
  CODEX_EVENT,
  CODEX_METHOD,
  CODEX_MINIMUM_VERSION,
  CODEX_NOTIFY,
  type CodexAgentMessageDelta,
  type CodexDecision,
  type CodexItemNotification,
  type CodexModelListResult,
  type CodexTokenUsageNotification,
  type CodexThreadResult,
  type CodexTurnNotification,
  type CodexTurnResult,
} from './protocol.js';
import { CODEX_CAPABILITIES, mapItemStatus, mapItemToActivity } from './capabilities.js';
import { deliveryClassForEvent } from '../../rateTrace.js';
import { reasoningUpsert } from '../../reasoning.js';
import { CODEX_REASONING_SUMMARY, codexReasoningDelta, codexReasoningText } from './reasoning.js';
import {
  CODEX_APP_SERVER_ARGS,
  CODEX_PROMPT_DELIVERY,
  CODEX_READY_TIMEOUT_MS,
} from './launchProfile.js';

export {
  CODEX_APP_SERVER_ARGS,
  CODEX_PROMPT_DELIVERY,
  CODEX_READY_TIMEOUT_MS,
};
import { codexConfigurationTargets, detectCodex, type CodexDetection } from './settings.js';
import {
  inlinePreparedBlocks,
  itemUpsert,
  persistPreparedArtifacts,
  prepareJsonBlock,
  prepareTextBlock,
  type ArtifactContentClient,
  type PreparedContentBlock,
  TranscriptEmitter,
} from '../../transcriptV2.js';
import { extractAgentMessageText, reconcileCodexSession } from './reconcile.js';
import { codexTurnTerminal } from './turnLifecycle.js';
import { universalToolBlocks } from '../../universalToolProjection.js';
import {
  classifyRootTurnStart,
  isActiveRootTurn,
} from './executionScope.js';
import {
  createCodexSubagentTasks,
  consumeSubagentCapacityDiagnostic,
  registerSubagentActivity,
  registerThreadSpawn,
  routeSubagentNotification,
  type CodexSubagentTasks,
} from './subagentTasks.js';

export const CODEX_HARNESS_ID = 'codex';
export const CODEX_ADAPTER_VERSION = 'codex-app-server/1.0.0';

/**
 * How long a user's cancel waits for Codex to acknowledge `turn/interrupt`
 * before the host stops the turn on its own authority. Kept well under the
 * default request deadline: a stop the user pressed must feel immediate, and a
 * vendor wedged inside a hung native sub-agent will never answer at all.
 */
export const CODEX_INTERRUPT_DEADLINE_MS = 4_000;

/** Injected so every unit test runs without a Codex binary or a process. */
export interface CodexAdapterOptions {
  readonly emit: AdapterEventSink;
  readonly emitV2?: FlowControlledAdapterEventSink;
  readonly content?: ArtifactContentClient;
  /** Executable to run. Defaults to `codex` on `PATH`. */
  readonly executablePath?: string;
  readonly spawnFn?: SpawnFn;
  /** Replaces the child process entirely. Used by fixture-driven tests. */
  readonly channelFactory?: (session: CreateSessionRequest) => JsonRpcChannel;
  /** Detection seam, so tests do not shell out. */
  readonly detectFn?: (request: DetectRequest) => Promise<CodexDetection>;
}

/** One live Codex conversation. */
export interface CodexSession extends AdapterSession {
  readonly execMcp: ExecMcpServer | null | undefined;
  readonly privateDiagnostics?: true;
  nativeSessionId: string | null;
  readonly client: JsonRpcClient;
  readonly channel: JsonRpcChannel;
  /** The turn Codex most recently told us it started. Needed by `turn/interrupt`. */
  activeTurnId: string | null;
  /** Native start already published for the active turn, if any. */
  emittedStartTurnId: string | null;
  activeExecTurnId: string | null;
  /** Map of execTurnId -> nativeTurnId for historical turn reconciliation. */
  readonly turnIdMap: Map<string, string>;
  /** Approval requests awaiting the user, keyed by the id Exec showed them. */
  readonly pendingApprovals: Map<string, { requestId: unknown; method: string }>;
  /** Explicitly registered Codex child threads. Never infer a child from an id. */
  readonly subagentTasks: CodexSubagentTasks;
  closed: boolean;
  readonly transcriptProtocol: 'v1' | 'v2';
  /** Unique per opened session, so counter-numbered ids never repeat across runs. */
  readonly eventEpoch: string;
  steered: boolean;
  /** A private lesson writer: no Exec tools, no browser steering, no writes. */
  readonly toolFree: boolean;
}

export class CodexAdapter implements HarnessAdapter {
  readonly harnessId = CODEX_HARNESS_ID;
  readonly adapterVersion = CODEX_ADAPTER_VERSION;
  readonly supportsToolFreeOutput = true as const;
  readonly supportedTranscriptProtocols = ['v1', 'v2'] as const;

  private readonly sessions = new Map<string, CodexSession>();
  /**
   * Monotonic suffix making a synthesised event id unique.
   *
   * Codex gives no id to a delta or an error notification, and the ledger
   * deduplicates on event id. Without this, two identical deltas in one turn
   * would collapse into one and the message would lose text.
   */
  private eventCounter = 0;

  // Event timestamps are the host's job, not the adapter's: one clock for the
  // whole stream keeps ordering comparable across packs.
  private readonly transcript: TranscriptEmitter;

  constructor(private readonly options: CodexAdapterOptions) {
    this.transcript = new TranscriptEmitter(options.emit, options.emitV2);
  }

  async detect(request: DetectRequest): Promise<HarnessInventoryItem> {
    const detect = this.options.detectFn ?? detectCodex;
    const detection = await detect({
      executablePath: request.executablePath ?? this.options.executablePath,
    });

    const base = {
      harnessId: CODEX_HARNESS_ID,
      displayName: 'Codex',
      tier: 'A' as const,
      adapterVersion: CODEX_ADAPTER_VERSION,
      capabilities: CODEX_CAPABILITIES,
      configuration: codexConfigurationTargets(detection),
    };

    if (!detection.installed) {
      return {
        ...base,
        detected: false,
        readiness: 'not_installed',
        readinessDetail: 'Install the Codex command line tool to use it in Exec.',
        models: [],
      };
    }
    if (!detection.versionSupported) {
      return {
        ...base,
        detected: true,
        version: detection.version,
        readiness: 'incompatible',
        readinessDetail: `Update Codex to ${CODEX_MINIMUM_VERSION} or newer to use it in Exec.`,
        models: [],
      };
    }
    if (!detection.signedIn) {
      return {
        ...base,
        detected: true,
        version: detection.version,
        readiness: 'needs_sign_in',
        readinessDetail: 'Sign in to Codex to use it in Exec.',
        models: [],
      };
    }
    return {
      ...base,
      detected: true,
      version: detection.version,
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

  /**
   * Start or reattach one Codex thread.
   *
   * A failure anywhere here closes the child before rethrowing. Leaving a live
   * `codex app-server` behind after a failed create would leak a process that
   * still holds the worktree.
   */
  private async open(
    request: CreateSessionRequest,
    resumeThreadId: string | null,
  ): Promise<AdapterSessionReady> {
    const execMcp = execMcpForSession(request, CODEX_HARNESS_ID);
    const canvas = execMcp?.canvasOnly === true;
    if (canvas && this.sessions.has(request.sessionId)) {
      throw new AdapterError('invalid_request', 'This coding conversation is already connecting.', true);
    }
    const channel = this.openChannel(request, execMcp);
    const session: CodexSession = {
      execMcp,
      ...(request.customMcpConfig !== undefined ? { privateDiagnostics: true as const } : {}),
      sessionId: request.sessionId,
      bindingGeneration: request.bindingGeneration,
      nativeSessionId: resumeThreadId,
      worktreePath: request.worktreePath,
      modelId: request.modelId ?? null,
      client: undefined as unknown as JsonRpcClient,
      channel,
      activeTurnId: null,
      emittedStartTurnId: null,
      activeExecTurnId: null,
      turnIdMap: new Map(),
      pendingApprovals: new Map(),
      subagentTasks: createCodexSubagentTasks(),
      closed: false,
      transcriptProtocol: request.transcriptProtocol ?? 'v1',
      ...(request.filePolicy ? { filePolicy: request.filePolicy } : {}),
      eventEpoch: newEventEpoch(),
      steered: false,
      toolFree: request.sessionMode === 'tool_free_output',
    };
    const client = new JsonRpcClient({
      channel,
      onNotification: (method, params) => this.onNotification(session, method, params),
      onServerRequest: (serverRequest) => this.onServerRequest(session, serverRequest),
      onClose: (reason) => this.onClose(session, reason),
    });
    Object.assign(session, { client });
    // Canvas reserves its provisional owner before asynchronous startup.
    if (canvas) this.sessions.set(request.sessionId, session);

    try {
      await client.request(CODEX_METHOD.initialize, {
        clientInfo: { ...CODEX_CLIENT_INFO, version: CODEX_ADAPTER_VERSION },
      });
      // Codex answers `initialize` directly; `initialized` is the client's
      // acknowledgement that the handshake is complete. Source: ClientNotification.
      client.notify(CODEX_NOTIFY.initialized);

      const thread = await this.startThread(client, request, resumeThreadId, execMcp);
      const threadId = thread.thread?.id;
      if (typeof threadId !== 'string' || threadId === '') {
        throw new AdapterError('native_protocol_error', 'Codex did not return a usable session.');
      }
      session.nativeSessionId = threadId;
      // Codex reports the model it actually chose. Recording *that*, rather than
      // what Exec asked for, keeps the conversation's provenance truthful.
      const resolvedModel = typeof thread.model === 'string' ? thread.model : request.modelId ?? null;
      Object.assign(session, { modelId: resolvedModel });

      const models = await this.listModels(client, execMcp);
      this.sessions.set(request.sessionId, session);

      return {
        session,
        capabilities: CODEX_CAPABILITIES,
        models,
        // Codex exposes no commands through the app-server, and its capability
        // declaration says so. An empty list here is the honest answer.
        commands: [] as HarnessCommand[],
      };
    } catch (error) {
      client.close('the Codex session could not be started');
      if (canvas) {
        session.closed = true;
        const cleanupAttempt = this.closeChannel(channel);
        try {
          await cleanupAttempt;
        } catch {
          throw new AdapterStartupCleanupError(
            'Exec could not finish closing this Codex conversation.', session, cleanupAttempt,
          );
        }
        if (this.sessions.get(request.sessionId) === session) this.sessions.delete(request.sessionId);
      } else {
        await this.closeChannel(channel);
      }
      if (request.customMcpConfig !== undefined) throw new AdapterError(
        'native_protocol_error', 'Codex could not connect the configured tools. Check their settings and try again.', true,
      );
      throw this.toAdapterError(error, 'Exec could not start a Codex session in this worktree.', execMcp);
    }
  }

  private openChannel(
    request: CreateSessionRequest,
    execMcp: ExecMcpServer | null | undefined,
  ): JsonRpcChannel {
    if (this.options.channelFactory) return this.options.channelFactory(request);
    return new ChildProcessChannel({
      command: this.options.executablePath ?? 'codex',
      args: [...CODEX_APP_SERVER_ARGS, ...codexMcpArgs(execMcp)],
      // The validated worktree, and nowhere else.
      cwd: request.worktreePath,
      env: {
        ...sessionEnvironmentForChild(request.planningEnvironment),
        ...execMcpChildEnvironment(execMcp),
      },
      logTag: CODEX_HARNESS_ID,
      ...(request.customMcpConfig !== undefined ? { privateDiagnostics: true as const } : {}),
      spawnFn: this.options.spawnFn,
      ...(execMcp?.canvasOnly === true ? { exitRequired: true as const } : {}),
    });
  }

  private async startThread(
    client: JsonRpcClient,
    request: CreateSessionRequest,
    resumeThreadId: string | null,
    execMcp: ExecMcpServer | null | undefined,
  ): Promise<CodexThreadResult> {
    const toolFree = request.sessionMode === 'tool_free_output';
    const developerInstructions = toolFree ? '' : [
      browserToolDeveloperInstructions(execMcp),
    ]
      .filter((part): part is string => Boolean(part))
      .join('\n\n');
    const customConfig = customCodexMcp(request);
    const params: JsonObject = {
      cwd: request.worktreePath,
      ...(customConfig ? { config: customConfig } : {}),
      ...(developerInstructions ? { developerInstructions } : {}),
      // A writer leaves no history, cannot change files, and is never asked to
      // approve anything: a request for approval would wait for no one.
      ...(toolFree
        ? { ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' }
        : request.filePolicy === 'read_only'
          ? { sandbox: 'read-only' }
          : request.filePolicy === 'mutating'
            // A delegated worker has nobody watching it, and Codex asks before every edit in a
            // directory it does not trust. Confine it to its own worktree instead: the sandbox,
            // not a reading of the paths in a patch, keeps its edits there, and a request to go
            // beyond it is still put to a person.
            ? { sandbox: 'workspace-write', approvalPolicy: 'on-request' }
            : {}),
    };
    if (request.modelId) params.model = request.modelId;

    if (resumeThreadId === null) {
      return (await client.request(CODEX_METHOD.threadStart, params)) as unknown as CodexThreadResult;
    }
    try {
      return (await client.request(CODEX_METHOD.threadResume, {
        ...params,
        threadId: resumeThreadId,
      })) as unknown as CodexThreadResult;
    } catch (error) {
      // A thread Codex has forgotten (archived, or a different Codex home) must
      // not silently become a *new* thread: the user would think their history
      // was still attached. Fail, and let the product offer a fresh session.
      if (error instanceof JsonRpcError) {
        throw new AdapterError(
          'unknown_session',
          'Codex could not reopen this conversation. Start a new one to continue.',
          false,
        );
      }
      throw error;
    }
  }

  /**
   * Codex's model catalog.
   *
   * A failure here is not fatal: a session with an unknown catalog is still
   * usable, and refusing to open one because a list call failed would be a
   * worse outcome than an empty model selector.
   */
  private async listModels(
    client: JsonRpcClient, execMcp: ExecMcpServer | null | undefined,
  ): Promise<HarnessModel[]> {
    try {
      const result = (await client.request(CODEX_METHOD.modelList, {})) as unknown as CodexModelListResult;
      return (result.data ?? [])
        .filter((model) => model.hidden !== true)
        .map((model) => {
          // Reported, never inferred. The ladder differs per model within one
          // catalog, so the only reliable source is the catalog itself.
          const efforts = (model.supportedReasoningEfforts ?? [])
            .filter((option) => typeof option?.reasoningEffort === 'string' && option.reasoningEffort !== '')
            .map((option) => ({
              id: option.reasoningEffort,
              ...(option.description ? { description: option.description } : {}),
            }));
          return {
            id: model.id,
            displayName: model.displayName ?? model.id,
            isDefault: model.isDefault === true,
            ...(model.description ? { description: model.description } : {}),
            ...(efforts.length > 0 ? { efforts } : {}),
            // Only meaningful as one of the rungs above. A default that is not
            // on the ladder would put the control in a state it cannot return
            // to, so it is dropped rather than shown.
            ...(model.defaultReasoningEffort
              && efforts.some((effort) => effort.id === model.defaultReasoningEffort)
              ? { defaultEffort: model.defaultReasoningEffort }
              : {}),
          };
        });
    } catch (error) {
      this.log(execMcp?.canvasOnly ? 'Canvas model catalog could not be read.'
        : `model/list failed: ${describe(error)}`);
      return [];
    }
  }

  /** Send the user's exact text as one Codex turn. */
  async send(
    session: AdapterSession,
    exactText: string,
    context?: TurnDispatchContext,
  ): Promise<void> {
    const bound = this.require(session);
    bound.activeExecTurnId = context?.execTurnId ?? null;
    try {
      const text = bound.toolFree
        ? exactText
        : browserPromptPreamble(exactText, bound.execMcp, bound.steered);
      bound.steered = true;
      const result = (await bound.client.request(CODEX_METHOD.turnStart, {
        threadId: this.requireThreadId(bound),
        // Byte for byte. No prompt assembly, no memory injection, no rewriting.
        input: [{ type: 'text', text }],
        // The vendor's own value, returned to it unchanged. Source:
        // `TurnStartParams.json` -> `effort`, "Override the reasoning effort for
        // this turn and subsequent turns". Omitted entirely when nothing was
        // chosen, so the thread keeps whatever effort it already had.
        ...(context?.effort ? { effort: context.effort } : {}),
        // `TurnStartParams.json` -> `summary`. Without it Codex falls back to the model's own
        // default, which is `none` for many models, and then sends no reasoning at all. Measured
        // against codex-cli 0.162.1: no summary means zero summaryTextDelta, `auto` streams them.
        summary: CODEX_REASONING_SUMMARY,
      })) as unknown as CodexTurnResult;
      const turnId = result.turn?.id;
      if (typeof turnId === 'string') {
        bound.activeTurnId = turnId;
        if (bound.activeExecTurnId) bound.turnIdMap.set(bound.activeExecTurnId, turnId);
      }
    } catch (error) {
      bound.activeExecTurnId = null;
      throw this.toAdapterError(error, 'Codex could not start that task.', bound.execMcp, bound.privateDiagnostics);
    }
  }

  /** Steer an active Codex turn via `turn/steer` (`O4.2`). */
  async inject(
    session: AdapterSession,
    exactText: string,
    _options?: InjectOptions,
  ): Promise<InjectOutcome> {
    const bound = this.require(session);
    const expectedTurnId = bound.activeTurnId;
    if (expectedTurnId === null) {
      return { injected: false, reason: 'no_active_turn' };
    }
    try {
      await bound.client.request(CODEX_METHOD.turnSteer, {
        threadId: this.requireThreadId(bound),
        input: [{ type: 'text', text: exactText }],
        expectedTurnId,
      });
      return { injected: true };
    } catch (error) {
      if (error instanceof JsonRpcError) {
        return { injected: false, reason: 'turn_mismatch' };
      }
      throw this.toAdapterError(error, 'Codex could not steer the active turn.', bound.execMcp, bound.privateDiagnostics);
    }
  }

  /**
   * Codex advertises no commands through the app-server, so this is unreachable
   * through a correctly-behaving host. It stays explicit rather than throwing a
   * generic error, because "unsupported" and "broken" must not look alike.
   */
  async invokeCommand(
    _session: AdapterSession,
    _command: HarnessCommand,
    _argumentText?: string,
    _context?: TurnDispatchContext,
  ): Promise<void> {
    throw new AdapterError(
      'unsupported_capability',
      'Codex does not offer slash commands through Exec.',
    );
  }

  /**
   * Answer an approval Codex is blocked on.
   *
   * Anything other than an explicit allow is a denial. A malformed or unknown
   * response must never widen access.
   */
  async respond(
    session: AdapterSession,
    nativeRequestId: string,
    response: Record<string, unknown>,
  ): Promise<void> {
    const bound = this.require(session);
    const pending = bound.pendingApprovals.get(nativeRequestId);
    if (!pending) {
      // Already answered, or from a previous process. Not an error the user needs.
      this.log(`ignored a response for an approval that is no longer pending`);
      return;
    }
    bound.pendingApprovals.delete(nativeRequestId);
    // `decline` rather than `cancel`: the user refused one action, not the task.
    const decision: CodexDecision =
      response.decision === CODEX_DECISION.accept || response.allow === true
        ? CODEX_DECISION.accept
        : CODEX_DECISION.decline;
    bound.client.respond(pending.requestId as never, { decision });
    // The agent carries on, whether it was allowed or refused, once nothing else is pending.
    if (bound.pendingApprovals.size === 0) {
      this.emitCoalesced(bound, `phase:${nativeRequestId}:working`, { kind: 'phase_changed', phase: 'working' });
    }
  }

  /**
   * Stop the in-flight turn.
   *
   * Interrupt is idempotent *by intent*: the user asked for the work to stop, so
   * "it was already stopped" is success, not failure. Three cases reach that same
   * outcome, and collapsing them is deliberate:
   *
   * 1. Exec never saw a turn start. Nothing to do.
   * 2. Codex answers `no active turn to interrupt`. This is a real race, observed
   *    against codex-cli 0.145.0: the turn finished between the user pressing stop
   *    and the request landing. Surfacing an error here would tell the user their
   *    stop failed when the work is, in fact, stopped.
   * 3. Codex rejects the interrupt for any other protocol reason. Logged, because
   *    the user still cannot act on it, and the next interaction will surface a
   *    genuinely broken session.
   *
   * A transport timeout is not a stop confirmation. Keeping the native target
   * lets the Host retain turn ownership until a real terminal or process exit.
   */
  async interrupt(session: AdapterSession): Promise<void> {
    const bound = this.require(session);
    const turnId = bound.activeTurnId;
    if (turnId === null) return;

    try {
      await bound.client.request(
        CODEX_METHOD.turnInterrupt,
        {
          threadId: this.requireThreadId(bound),
          turnId,
        },
        CODEX_INTERRUPT_DEADLINE_MS,
      );
    } catch (error) {
      if (error instanceof JsonRpcError) {
        if (error.message.includes('no active turn')) {
          // Codex has authoritatively confirmed there is no native work left.
          // The Host receives the successful interrupt result and writes the
          // one durable interrupted terminal through its own coordinator.
          bound.activeTurnId = null;
          bound.emittedStartTurnId = null;
          bound.activeExecTurnId = null;
          return;
        }
        this.log(bound.execMcp?.canvasOnly ? 'Canvas task stop could not be confirmed.'
          : `interrupt was refused (${error.message})`);
      }
      throw this.toAdapterError(error, 'Codex could not confirm that the task stopped.', bound.execMcp, bound.privateDiagnostics);
    }
  }

  /** Release the child process. Safe to call twice. */
  async close(session: AdapterSession): Promise<void> {
    const bound = this.sessions.get(session.sessionId);
    if (!bound) return;
    // A Canvas owner stays mapped until its channel confirms physical exit, so a
    // manual retry reaches this same object even when `closed` is already set. Only
    // that object may close it, and a stale Canvas handle must not release an ordinary
    // successor with the same id. Between ordinary conversations the id is enough, as
    // it always was.
    const canvas = bound.execMcp?.canvasOnly === true;
    const canvasHandle = (session as Partial<CodexSession>).execMcp?.canvasOnly === true;
    if ((canvas || canvasHandle) && bound !== session) return;
    if (bound.closed && !canvas) return;
    bound.closed = true;
    if (!canvas) this.sessions.delete(session.sessionId);

    // Release everything Codex is still blocked on, so its process can exit rather
    // than sit waiting for an answer that will never come. `cancel` rather than
    // `decline`: the turn is going away with the session, so continuing it would
    // orphan work against a worktree nobody is watching.
    for (const [, pending] of bound.pendingApprovals) {
      bound.client.respond(pending.requestId as never, { decision: CODEX_DECISION.cancel });
    }
    bound.pendingApprovals.clear();
    bound.client.close('the Codex session was closed');
    if (!canvas) {
      await this.closeChannel(bound.channel);
      return;
    }
    try {
      await this.closeChannel(bound.channel);
    } catch {
      throw new AdapterError(
        'native_protocol_error', 'Exec could not finish closing this Codex conversation.', true,
      );
    }
    if (this.sessions.get(session.sessionId) === bound) this.sessions.delete(session.sessionId);
  }

  async reconcile(
    session: AdapterSession,
    execTurnId: string,
    reason: 'host_restart' | 'missing_output' | 'pressure' = 'missing_output',
    nativeTurnId?: string,
  ): Promise<void> {
    const bound = this.require(session);
    await reconcileCodexSession(
      session,
      bound,
      execTurnId,
      reason,
      this.options.content,
      (_turnId, eventId, event) => this.emitDurable(bound, eventId, event, execTurnId),
      undefined,
      nativeTurnId,
    );
  }

  async probeConfiguration(targetId: string): Promise<HarnessConfigurationTarget> {
    const detect = this.options.detectFn ?? detectCodex;
    const detection = await detect({ executablePath: this.options.executablePath });
    const target = codexConfigurationTargets(detection).find((entry) => entry.id === targetId);
    if (!target) {
      throw new AdapterError('invalid_request', 'That Codex setting is not available.');
    }
    return target;
  }

  // --- inbound ---------------------------------------------------------------

  private async onNotification(session: CodexSession, method: string, params: JsonObject): Promise<void> {
    if (this.interceptSubagentNotification(session, method, params)) return;
    switch (method) {
      case CODEX_EVENT.threadStarted:
        // `thread/start` already supplied the bound identity. This confirms the
        // same control-plane transition and has no transcript semantic of its own.
        return;

      case CODEX_EVENT.turnStarted: {
        const notification = params as unknown as CodexTurnNotification;
        const admission = classifyRootTurnStart(
          session.nativeSessionId,
          notification.threadId,
          notification.turn?.id,
          session.activeTurnId,
          session.emittedStartTurnId,
        );
        if (admission.kind === 'accepted') {
          const turnId = admission.turnId;
          session.activeTurnId = turnId;
          session.emittedStartTurnId = turnId;
          if (session.activeExecTurnId) session.turnIdMap.set(session.activeExecTurnId, turnId);
          const committed = this.emitDurable(session, `turn:${turnId}:started`, {
            kind: 'turn',
            nativeTurnId: turnId,
            status: 'started',
          });
          this.emitCoalesced(session, `phase:${turnId}:working`, { kind: 'phase_changed', phase: 'working' });
          await committed;
        }
        return;
      }

      case CODEX_EVENT.turnCompleted: {
        const notification = params as unknown as CodexTurnNotification;
        const turnId = notification.turn?.id;
        if (!isActiveRootTurn(session.nativeSessionId, notification.threadId, turnId, session.activeTurnId)) {
          return;
        }
        const terminal = codexTurnTerminal(notification.turn?.status, CODEX_EVENT.turnCompleted);
        const committed = this.emitDurable(session, `turn:${turnId}:${terminal.status}`, {
          kind: 'turn',
          nativeTurnId: turnId,
          status: terminal.status,
        }, session.activeExecTurnId ?? undefined, terminal.runtime);
        session.activeTurnId = null;
        session.emittedStartTurnId = null;
        session.activeExecTurnId = null;
        this.emitCoalesced(session, `phase:${turnId}:idle`, {
          kind: 'phase_changed',
          phase: 'idle',
        });
        await committed;
        return;
      }

      case CODEX_EVENT.tokenUsageUpdated: {
        const notification = params as unknown as CodexTokenUsageNotification;
        // This adapter owns exactly one native Codex thread. Do not let a
        // malformed or future multiplexed notification pollute its accounting.
        if (
          typeof notification.threadId === 'string'
          && session.nativeSessionId !== null
          && notification.threadId !== session.nativeSessionId
        ) {
          return;
        }
        const usage = codexThreadUsageEvent(notification);
        if (usage === null) return;
        this.eventCounter += 1;
        this.emitCoalesced(
          session,
          `usage:${notification.turnId ?? 'thread'}:${session.eventEpoch}:${this.eventCounter}`,
          usage,
        );
        return;
      }

      case CODEX_EVENT.agentMessageDelta: {
        const delta = params as unknown as CodexAgentMessageDelta;
        if (typeof delta.itemId !== 'string' || typeof delta.delta !== 'string') return;
        // Deltas are transient and need uniqueness only for this live binding.
        this.eventCounter += 1;
        this.emitTransient(session, `delta:${delta.itemId}:${session.eventEpoch}:${this.eventCounter}`, {
          kind: 'message_delta',
          itemId: delta.itemId,
          text: delta.delta,
        });
        return;
      }

      case CODEX_EVENT.reasoningSummaryTextDelta:
      case CODEX_EVENT.reasoningSummaryPartAdded: {
        const reasoning = codexReasoningDelta(method, params);
        if (!reasoning) return;
        this.eventCounter += 1;
        this.emitTransient(
          session,
          `reasoning:${reasoning.itemId}:${session.eventEpoch}:${this.eventCounter}`,
          reasoning,
        );
        return;
      }

      case CODEX_EVENT.itemStarted:
      case CODEX_EVENT.itemCompleted: {
        const notification = params as unknown as CodexItemNotification;
        const item = notification.item;
        if (!item || typeof item.id !== 'string') return;
        const completed = method === CODEX_EVENT.itemCompleted;

        // A completed agent message is the authoritative text, superseding deltas.
        if (item.type === 'agentMessage') {
          const text = extractAgentMessageText(item as unknown as Record<string, unknown>);
          if (completed && text.length > 0) {
            if (session.transcriptProtocol === 'v2') {
              const canonicalKey = codexCanonicalKey(notification.turnId, item.id);
              const prepared = [prepareTextBlock('text', 'assistant.text', text, 1)];
              await this.emitDurable(session, `upsert:${canonicalKey}:1`, itemUpsert({
                canonicalKey,
                nativeItemId: item.id,
                revision: 1,
                semanticType: 'assistant.message',
                normalizedStatus: 'succeeded',
                ...(item.status ? { nativeStatus: item.status } : {}),
                blocks: inlinePreparedBlocks(canonicalKey, prepared),
              }));
              await persistPreparedArtifacts(
                this.options.content,
                session,
                session.activeExecTurnId,
                canonicalKey,
                prepared,
              );
            } else {
              await this.emitDurable(session, `item:${item.id}:completed`, {
                kind: 'message_completed', itemId: item.id, text,
              });
            }
          }
          return;
        }

        // Saved reasoning supersedes its live summary. Only a v2 transcript has a durable item.
        if (item.type === 'reasoning') {
          if (!completed || session.transcriptProtocol !== 'v2') return;
          const canonicalKey = codexCanonicalKey(notification.turnId, item.id);
          const upsert = reasoningUpsert({ canonicalKey, nativeItemId: item.id, text: codexReasoningText(item) });
          if (upsert) await this.emitDurable(session, `upsert:${canonicalKey}:1`, upsert);
          return;
        }

        const activity = mapItemToActivity(item);
        if (activity === null) return;
        if (session.transcriptProtocol === 'v2') {
          const revision = completed ? 1 : 0;
          const canonicalKey = codexCanonicalKey(notification.turnId, item.id);
          const prepared = codexItemBlocks(item, revision, completed);
          await this.emitDurable(session, `upsert:${canonicalKey}:${revision}`, itemUpsert({
            canonicalKey,
            nativeItemId: item.id,
            revision,
            semanticType: codexSemanticType(item.type),
            title: activity.label,
            normalizedStatus: normalizeActivityStatus(mapItemStatus(item.status, completed)),
            ...(item.status ? { nativeStatus: item.status } : {}),
            blocks: inlinePreparedBlocks(canonicalKey, prepared),
          }));
          await persistPreparedArtifacts(
            this.options.content,
            session,
            session.activeExecTurnId,
            canonicalKey,
            prepared,
          );
        } else {
          await this.emitDurable(session, `item:${item.id}:${completed ? 'completed' : 'started'}`, {
            kind: 'activity', itemId: item.id, label: activity.label,
            status: mapItemStatus(item.status, completed),
            ...(activity.detail ? { detail: activity.detail } : {}),
          });
        }
        return;
      }

      case CODEX_EVENT.error: {
        const message = typeof params.message === 'string' ? params.message : null;
        this.eventCounter += 1;
        await this.emitDurable(session, `error:${session.eventEpoch}:${this.eventCounter}`, {
          kind: 'error',
          failure: {
            code: 'native_protocol_error',
            // Codex's own words when it gave them, so the user sees what their
            // agent actually said rather than a generic substitute.
            message: session.execMcp?.canvasOnly
              ? 'Codex reported a problem with this Canvas task.'
              : message ?? 'Codex reported a problem with this task.',
            retryable: true,
          },
        });
        return;
      }

      default:
        this.noteUnknownVendorNotification(method);
        return;
    }
  }

  /**
   * Turn a blocking Codex approval into an Exec approval card.
   *
   * Every branch must either publish a card or answer Codex. A branch that does
   * neither leaves the agent blocked forever, which the user experiences as a
   * task that never finishes.
   */
  private onServerRequest(session: CodexSession, request: ServerRequest): void {
    if (request.method !== CODEX_APPROVAL.commandExecution && request.method !== CODEX_APPROVAL.fileChange) {
      this.noteUnknownVendorRequest(request.method);
      // Includes experimental user-input and MCP elicitation requests. Exec does
      // not claim those capabilities, so it declines rather than stalls.
      session.client.respondError(request.id, -32_601, 'Exec does not support that request');
      if (session.toolFree) {
        // The agent tried to ask something. Whatever it answers next was shaped
        // by a refused request, so the writer's output must be discarded.
        const questionId = `unsupported-${session.eventEpoch}-${String(request.id)}`;
        this.emit(session, questionId, {
          kind: 'question', nativeRequestId: questionId, prompt: 'The writer asked for input.',
        });
      }
      return;
    }
    if (session.closed) {
      // Nobody can be asked, and there is no turn worth continuing.
      session.client.respond(request.id, { decision: CODEX_DECISION.cancel });
      return;
    }
    if (session.filePolicy === 'read_only' && request.method === CODEX_APPROVAL.fileChange) {
      session.client.respond(request.id, { decision: CODEX_DECISION.decline });
      return;
    }


    // JSON-RPC ids restart at 0 in every Codex process, but the ledger keeps
    // ids for the conversation's lifetime. Without the epoch, the first
    // approval after a restart is dropped as a replay and Codex waits forever.
    const nativeRequestId = `approval-${session.eventEpoch}-${String(request.id)}`;
    session.pendingApprovals.set(nativeRequestId, { requestId: request.id, method: request.method });

    const isCommand = request.method === CODEX_APPROVAL.commandExecution;
    const command = readCommand(request.params);
    this.emit(session, nativeRequestId, {
      kind: 'approval_request',
      nativeRequestId,
      title: isCommand ? 'Run this command?' : 'Apply these changes?',
      summary: isCommand
        ? command ?? 'Codex wants to run a command in this worktree.'
        : 'Codex wants to change files in this worktree.',
      options: [
        { id: 'allow_once', label: 'Allow once', allows: true },
        { id: 'deny', label: "Don't allow", allows: false },
      ],
    });
    // An approval is a person's decision. Until it is answered the agent is waiting on them, and
    // the conversation must read that way, or a blocked worker looks like one that is working.
    this.emitCoalesced(session, `phase:${nativeRequestId}:waiting`, { kind: 'phase_changed', phase: 'waiting' });
  }

  /**
   * The Codex process went away.
   *
   * Publishing a terminal phase matters: without it the UI keeps a conversation
   * looking busy forever after its agent died.
   */
  private onClose(session: CodexSession, reason: string): void {
    // Capture the turn Codex was running before we clear it: a turn cut off by
    // process death must be settled, or the host keeps its turn open and the
    // conversation is stranded at `working` forever.
    const abandonedTurnId = session.activeTurnId;
    const abandonedExecTurnId = session.activeExecTurnId;
    session.pendingApprovals.clear();
    session.activeTurnId = null;
    session.emittedStartTurnId = null;
    session.activeExecTurnId = null;
    if (session.closed) return;
    session.closed = true;
    // A logical process end keeps a Canvas owner available for physical cleanup.
    if (session.execMcp?.canvasOnly !== true) this.sessions.delete(session.sessionId);
    this.log(session.privateDiagnostics ? 'Coding agent stopped.' : session.execMcp?.canvasOnly ? 'Canvas coding agent stopped.'
      : `session ${session.sessionId} ended: ${reason}`);
    if (abandonedTurnId !== null) {
      // Terminal turn before the phase, mirroring the order the other packs use,
      // so the host settles the turn before the UI is told the session failed.
      this.eventCounter += 1;
      const terminal = codexTurnTerminal('failed', 'process/exit');
      this.emit(session, `turn:${abandonedTurnId}:failed:${session.eventEpoch}:${this.eventCounter}`, {
        kind: 'turn',
        nativeTurnId: abandonedTurnId,
        status: terminal.status,
      }, terminal.runtime, undefined, abandonedExecTurnId ?? undefined);
    }
    this.eventCounter += 1;
    this.emit(session, `closed:${session.eventEpoch}:${this.eventCounter}`, {
      kind: 'error',
      failure: {
        code: 'native_protocol_error',
        message: 'Codex stopped unexpectedly. Send your task again to restart it.',
        retryable: true,
      },
    }, undefined, 'process_exit');
    this.emit(session, `phase:closed:${session.eventEpoch}:${this.eventCounter}`, {
      kind: 'phase_changed',
      phase: 'failed',
    });
  }

  // --- helpers ---------------------------------------------------------------

  /**
   * Child threads share Codex's app-server stream with the parent. Intercept
   * only the two vendor signals that prove a thread is a child, then prevent
   * every registered child frame from entering parent transcript mapping.
   */
  private interceptSubagentNotification(session: CodexSession, method: string, params: JsonObject): boolean {
    const rootThreadId = session.nativeSessionId;
    const spawnTurnId = session.activeExecTurnId;
    const registration = method === CODEX_EVENT.threadStarted
      ? registerThreadSpawn(session.subagentTasks, rootThreadId, params, spawnTurnId)
      : registerSubagentActivity(session.subagentTasks, rootThreadId, params, spawnTurnId);
    if (registration) {
      this.emitSubagentTask(session, registration);
      return true;
    }
    if (consumeSubagentCapacityDiagnostic(session.subagentTasks)) {
      this.log('dropped a Codex child because the 64-task routing limit is full');
    }

    const route = routeSubagentNotification(session.subagentTasks, rootThreadId, method, params);
    if (route.kind === 'parent') return false;
    if (route.kind === 'task') this.emitSubagentTask(session, route.task);
    return true;
  }

  /**
   * Task facts use an otherwise non-rendered legacy carrier during the V1/V2
   * transition. They are durable so a child lifecycle cannot be coalesced away;
   * Rust stores only the canonical task projection, never this carrier row.
   */
  private emitSubagentTask(session: CodexSession, runtime: HarnessRuntimeEventDraft): void {
    this.eventCounter += 1;
    const adapterEvent = this.adapterEvent(
      session,
      `subagent:${session.eventEpoch}:${this.eventCounter}`,
      { kind: 'usage', scope: 'thread', aggregation: 'cumulative' },
      undefined,
      runtime,
    );
    if (session.transcriptProtocol !== 'v2') {
      this.options.emit(session.sessionId, adapterEvent);
      return;
    }
    void this.transcript.durable(session, adapterEvent).catch(() => undefined);
  }

  private emit(
    session: CodexSession,
    eventId: string,
    event: Parameters<AdapterEventSink>[1]['event'],
    runtime?: AdapterEvent['runtime'],
    bindingExit?: AdapterEvent['bindingExit'],
    execTurnId?: string,
  ): void {
    const adapterEvent = this.adapterEvent(session, eventId, event, execTurnId, runtime, bindingExit);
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

  private adapterEvent(
    session: CodexSession,
    eventId: string,
    event: HarnessEvent,
    execTurnId?: string,
    runtime?: AdapterEvent['runtime'],
    bindingExit?: AdapterEvent['bindingExit'],
  ) {
    return {
      eventId: `${session.sessionId}:${eventId}`,
      bindingGeneration: session.bindingGeneration,
      ...(execTurnId ? { execTurnId } : {}),
      ...(runtime ? { runtime } : {}),
      ...(bindingExit ? { bindingExit } : {}),
      event,
    };
  }

  private noteUnknownVendorNotification(method: unknown): void {
    noteUnknownVendorEvent(this.harnessId, 'vendor_notification', method);
  }

  private noteUnknownVendorRequest(method: unknown): void {
    noteUnknownVendorEvent(this.harnessId, 'vendor_request', method);
  }

  private emitTransient(session: CodexSession, eventId: string, event: HarnessEvent): void {
    this.transcript.transient(session, this.adapterEvent(session, eventId, event));
  }

  private emitCoalesced(session: CodexSession, eventId: string, event: HarnessEvent): void {
    this.transcript.coalesced(session, this.adapterEvent(session, eventId, event));
  }

  private emitDurable(
    session: CodexSession,
    eventId: string,
    event: HarnessEvent,
    execTurnId?: string,
    runtime?: AdapterEvent['runtime'],
  ): Promise<void> {
    return this.transcript.durable(session, this.adapterEvent(session, eventId, event, execTurnId, runtime));
  }

  private require(session: AdapterSession): CodexSession {
    const bound = this.sessions.get(session.sessionId);
    if (!bound || bound.closed) {
      throw new AdapterError(
        'unknown_session',
        'This conversation is no longer connected to Codex.',
        true,
      );
    }
    return bound;
  }

  private requireThreadId(session: CodexSession): string {
    if (session.nativeSessionId === null) {
      throw new AdapterError('unknown_session', 'This Codex conversation is not ready yet.', true);
    }
    return session.nativeSessionId;
  }

  /**
   * Translate a transport or vendor failure into a user-safe adapter error.
   *
   * A JSON-RPC error message comes from Codex and is shown; anything else is
   * replaced, because an internal message can carry a path or a token.
   */
  private toAdapterError(
    error: unknown, fallback: string, execMcp?: ExecMcpServer | null, privateDiagnostics = false,
  ): AdapterError {
    if (execMcp?.canvasOnly || privateDiagnostics) {
      const code = error instanceof AdapterError ? error.code
        : error instanceof JsonRpcError ? 'native_protocol_error'
        : error instanceof JsonRpcTransportError
          ? error.kind === 'timeout' ? 'timeout' : 'native_protocol_error'
          : 'internal_error';
      return new AdapterError(code, fallback,
        error instanceof AdapterError ? error.retryable : true);
    }
    if (error instanceof AdapterError) return error;
    if (error instanceof JsonRpcError) {
      return new AdapterError('native_protocol_error', error.message || fallback, true);
    }
    if (error instanceof JsonRpcTransportError) {
      return error.kind === 'timeout'
        ? new AdapterError('timeout', 'Codex did not respond in time.', true)
        : new AdapterError('native_protocol_error', 'Exec lost its connection to Codex.', true);
    }
    this.log(`unexpected failure: ${describe(error)}`);
    return new AdapterError('internal_error', fallback, true);
  }

  private async closeChannel(channel: JsonRpcChannel): Promise<void> {
    if (channel instanceof ChildProcessChannel) await channel.close();
  }

  private log(message: string): void {
    process.stderr.write(`[${CODEX_HARNESS_ID}] ${message}\n`);
  }
}

/** Read a displayable command out of an approval payload, bounded. */
function readFullCommand(params: JsonObject): string | undefined {
  const command = params.command;
  const text = Array.isArray(command)
    ? command.filter((part): part is string => typeof part === 'string').join(' ')
    : typeof command === 'string'
      ? command
      : undefined;
  if (text === undefined || text.trim() === '') return undefined;
  return text;
}

/** Read a displayable command out of an approval payload, bounded. */
function readCommand(params: JsonObject): string | undefined {
  const text = readFullCommand(params);
  if (text === undefined) return undefined;
  return text.length > 400 ? `${text.slice(0, 399)}\u2026` : text;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Codex's `tokenUsage.total` is a running counter for the native thread.
 *
 * We intentionally do not map `last`: its schema does not promise that it is
 * the active Exec turn, while `total` has unambiguous replacement semantics.
 * Keeping that distinction on the event lets the durable usage ledger replace
 * snapshots rather than adding each progress update again.
 */
function codexThreadUsageEvent(
  notification: CodexTokenUsageNotification,
): Extract<HarnessEvent, { kind: 'usage' }> | null {
  const total = notification.tokenUsage?.total;
  if (!total) return null;
  const inputTokens = nonNegativeInteger(total.inputTokens);
  const cachedReadTokens = nonNegativeInteger(total.cachedInputTokens);
  const cachedWriteTokens = nonNegativeInteger(total.cacheWriteInputTokens);
  const outputTokens = nonNegativeInteger(total.outputTokens);
  const reasoningOutputTokens = nonNegativeInteger(total.reasoningOutputTokens);
  const totalTokens = nonNegativeInteger(total.totalTokens);
  if (
    inputTokens === undefined
    && cachedReadTokens === undefined
    && cachedWriteTokens === undefined
    && outputTokens === undefined
    && reasoningOutputTokens === undefined
    && totalTokens === undefined
  ) {
    return null;
  }
  return {
    kind: 'usage',
    scope: 'thread',
    aggregation: 'cumulative',
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(cachedReadTokens !== undefined ? { cachedReadTokens } : {}),
    ...(cachedWriteTokens !== undefined ? { cachedWriteTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

export function codexCanonicalKey(turnId: string, itemId: string): string {
  return `turn/${turnId}/item/${itemId}`;
}

export function normalizeActivityStatus(
  status: 'started' | 'succeeded' | 'failed' | 'cancelled',
): 'working' | 'succeeded' | 'failed' | 'cancelled' {
  return status === 'started' ? 'working' : status;
}

export function codexSemanticType(type: string): string {
  switch (type) {
    case 'commandExecution': return 'tool.command';
    case 'fileChange': return 'file.change';
    case 'mcpToolCall': return 'tool.mcp';
    case 'dynamicToolCall': return 'tool.dynamic';
    case 'webSearch': return 'web.search';
    case 'imageView': return 'image.view';
    case 'plan': return 'plan.update';
    default: return `codex.${type}`;
  }
}

/**
 * Is this a tool call - MCP, dynamic, or a vendor item type Exec does not know?
 *
 * These are the items whose payload shape Exec cannot predict, so they go
 * through the universal projection rather than a fixed field list.
 */
function isToolCallFamily(type: string): boolean {
  return type === 'mcpToolCall'
    || type === 'dynamicToolCall'
    || codexSemanticType(type).startsWith('codex.');
}

export function codexItemBlocks(
  item: import('./protocol.js').CodexThreadItem,
  revision: number,
  completed: boolean,
): PreparedContentBlock[] {
  // Tool calls - including native sub-agent spawns and any future vendor item
  // type - carry their arguments and result under keys the typed shape does not
  // name. Project them universally so nothing is dropped and a new event type
  // needs no code: whatever the agent sent reaches the reader as input, output,
  // or details.
  if (isToolCallFamily(item.type)) {
    return universalToolBlocks(item as unknown as Record<string, unknown>, revision);
  }

  // Content item types Exec renders specially. These have well-known shapes, so
  // they keep their curated presentation on top of the universal base.
  const blocks: PreparedContentBlock[] = [];
  if (item.command !== undefined) {
    blocks.push(prepareJsonBlock('input', 'tool.input.command', item.command, revision, 0, 'Input'));
  }
  if (item.changes !== undefined) {
    blocks.push(prepareJsonBlock('changes', 'file.changes', item.changes, revision, 1, 'Changes'));
  }
  // A text block is made only from text. Codex reports a field that does not apply as `null`, for
  // example the output of a command the person declined, and `null` is not `undefined`.
  if (typeof item.query === 'string') {
    blocks.push(prepareTextBlock('query', 'web.search.query', item.query, revision, 3, 'Query'));
  }
  if (completed && typeof item.aggregatedOutput === 'string') {
    blocks.push(prepareTextBlock('output', 'tool.output', item.aggregatedOutput, revision, 4, 'Output', 'tool_output'));
  }
  // Codex reports `exitCode: null` on item/started. Persisting that provisional
  // value creates a block the completed update then has to move behind output,
  // violating the ledger's immutable block identity and quarantining the turn.
  if (completed && item.exitCode !== undefined) {
    blocks.push(prepareJsonBlock('exit', 'tool.exit', { exitCode: item.exitCode }, revision, 5, 'Exit'));
  }
  if (item.path !== undefined) {
    blocks.push(prepareJsonBlock('path', 'image.path', { path: item.path }, revision, 6, 'Image'));
  }
  if (item.type === 'plan' && typeof item.text === 'string') {
    blocks.push(prepareTextBlock('plan', 'plan.text', item.text, revision, 7, 'Plan'));
  }
  return blocks;
}
