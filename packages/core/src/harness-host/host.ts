/**
 * The Harness Host router.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T3).
 *
 * One desktop starts one Harness Host process. This class is that process's whole
 * behavior: hold the pack registry, map an Exec conversation id to exactly one
 * adapter session, assign per-scope event sequences, and answer every request
 * exactly once.
 *
 * What it deliberately does not do, because the product depends on it not doing
 * these things:
 *
 * - call a model, or rewrite a single byte of the user's task text,
 * - execute a tool, choose a model, or invent a working directory,
 * - write to SQLite; durable history is Rust's job,
 * - normalize one harness's commands, models, or approvals into another's.
 *
 * The transport is injected, so the entire router is testable without spawning a
 * process or touching a pipe.
 */

import type {
  HarnessCommand,
  HarnessCapabilities,
  HarnessEvent,
  HarnessFailure,
  HarnessHostToHost,
  HarnessInventoryItem,
  HarnessModel,
  HarnessRequest,
  HarnessResponse,
  HostToHarnessHost,
  SessionPhase,
} from './protocol.js';
import type {
  AdapterEvent,
  AdapterEventSink,
  AdapterSession,
  CreateSessionRequest,
  FlowControlledAdapterEventSink,
  HarnessAdapter,
} from './adapter.js';
import { AdapterError, AdapterStartupCleanupError } from './adapter.js';
import { customMcpForSession } from './mcp/customMcpConfig.js';
import { HarnessModelCatalogCache } from './modelCatalogCache.js';
import { discoverHarnessModels } from './modelDiscovery.js';
import { invalidateLoginShellEnvCache, prepareLoginShellEnvironment } from './transport/loginShellEnv.js';
import type {
  HarnessSessionOperationInput,
  HarnessSessionOperationRecorder,
} from '../diagnostics/recorder.js';
import { recordAdapterTurnSettled, recordSessionOperationMetrics, recordTurnSettled } from './sessionMetrics.js';
import { deliveryClassForEvent, type HarnessRateTraceSink } from './rateTrace.js';
import { BoundedBindingGenerations } from './bindingGenerations.js';
import { PendingStartup, PendingStartups } from './pendingStartups.js';
import {
  abandonedTurnSettlement,
  beginTurnState,
  recordTurnProgress,
  resumeAfterUserInput,
  synthesizedTurnSettlement,
  type ActiveTurnState,
  type SynthesizedTurnTerminal,
  type TurnSettlementReason,
  type TurnWatchdogPolicy,
  waitForUser,
  watchdogExpired,
} from './turnSettlement.js';
import {
  HARNESS_TURN_CEILING_MS,
  HARNESS_TURN_IDLE_TIMEOUT_MS,
} from './deadlines.js';
import {
  createHarnessRuntimeEvent,
  runtimeEventDraftFromLegacy,
} from './runtimeEvent.js';
import type { HarnessRuntimeEventDraft } from './runtimeEvent.js';
import { withUsableTitle } from './toolTitle.js';
import { HarnessTextLane } from './textLane.js';
import { RestrictedOutput } from './restrictedOutput.js';
import { dispatchSessionInject } from './sessionInjection.js';
import {
  MAX_ACTIVE_HARNESS_SESSIONS,
  type CoalescedStateKey,
  type SequencedFrameFactory,
} from './outboundArbiter.js';
import {
  HARNESS_PROTOCOL_VERSION,
  decodeHostFrame,
  describeFrameError,
  encodeFrame,
  harnessHost,
} from './codec.js';

/** Where the host writes frames and diagnostics. Injected for tests. */
export interface HostTransport {
  /** Write one protocol frame. The caller adds no newline. */
  send(frame: HarnessHostToHost, priority?: 'ordinary' | 'urgent'): void | Promise<void>;
  /** V2 bounded event path. V1 test transports may omit it. */
  sendEvent?(
    deliveryClass: 'durable' | 'coalesced' | 'transient',
    sessionId: string | null,
    coalescedKey: CoalescedStateKey | null,
    createLine: SequencedFrameFactory,
  ): Promise<boolean>;
  /** Synchronous best-effort admission for V2 transient hints. */
  trySendTransient?(sessionId: string | null, createLine: SequencedFrameFactory): boolean;
  /**
   * Resolves when the pipe has nothing queued.
   *
   * This is what lets a producer that must not lose its output wait for a free
   * writer instead of dropping a refused frame or spinning on admission.
   */
  whenIdle?(): Promise<void>;
  forgetSession?(sessionId: string): void;
  /** Diagnostics. Never protocol; never user text or secrets. */
  log(message: string): void;
}

interface BoundSession {
  readonly adapter: HarnessAdapter;
  readonly session: AdapterSession;
  /** Immutable Rust-owned identity captured at the moment this Host bound it. */
  readonly requestedIdentity: LiveBindingIdentity;
  readonly threadId: string;
  readonly bindingGeneration: number;
  readonly capabilities: HarnessCapabilities;
  models: HarnessModel[];
  commands: HarnessCommand[];
  /**
   * Response snapshot for a reused ready result.
   * It is never durable authority, admission identity, or a replacement for
   * an adapter's phase_changed event.
   */
  phase: SessionPhase;
  activeTurn: ActiveTurnState | null;
  /** A Host terminal claimed synchronously and awaiting durable delivery. */
  settlingTurn: ActiveTurnState | null;
  reconcileTurnId: string | null;
  /** The external (Rust-owned) session id this binding answers to. Needed so the
   * host can synthesize a settlement event without threading the id through the
   * settlement call sites. */
  readonly externalSessionId: string;
  readonly restrictedOutput: RestrictedOutput | null;
  /** Captured once at bind from the trusted create request; never from adapter or event data. */
  readonly canvasScoped: boolean;
  /** Set by Canvas quarantine only; denies live use, never denies session.close. */
  quarantined: boolean;
}

interface DurableDeliveryLane {
  /** Never rejects, so one refused frame cannot poison later delivery. */
  tail: Promise<void>;
  queued: number;
}

const MAX_QUEUED_DURABLE_EVENTS_PER_SESSION = 256;
const RESERVED_TERMINAL_DELIVERY_SLOTS = 1;

interface LiveBindingIdentity {
  readonly harnessId: string;
  readonly threadId: string;
  readonly worktreePath: string;
  readonly nativeSessionId: string | null;
  readonly transcriptProtocol: 'v1' | 'v2';
}

type EventInput = Omit<AdapterEvent, 'bindingGeneration'> & {
  readonly bindingGeneration?: number;
  /** Internal marker for the one terminal a Host backstop is currently writing. */
  readonly hostSettlement?: true;
};

type ResumeAdmission =
  | { readonly kind: 'existing'; readonly ready: Extract<HarnessResponse, { op: 'session.ready' }> }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'resume_native' };

class SessionAdmissionError extends AdapterError {
  constructor(
    readonly sessionOperationOutcome: 'identity_conflict' | 'duplicate_create',
    message: string,
  ) {
    super('invalid_request', message);
  }
}

export interface HarnessHostOptions {
  readonly hostVersion: string;
  readonly adapters: readonly HarnessAdapter[];
  /** Pack-owned official setup pages, keyed by the same audited registry id. */
  readonly installationUrls?: Readonly<Record<string, string>>;
  readonly transport: HostTransport;
  readonly rateTrace?: HarnessRateTraceSink;
  /** Optional bounded recorder for redacted session create and resume outcomes. */
  readonly sessionOperationRecorder?: HarnessSessionOperationRecorder;
  /** Injected for deterministic event timestamps in tests. */
  readonly now?: () => number;
  /** Test seam and future per-capability policy override. Production uses the canonical bounds. */
  readonly turnWatchdogPolicy?: TurnWatchdogPolicy;
}

export class HarnessHost {
  private readonly adapters = new Map<string, HarnessAdapter>();
  private readonly sessions = new Map<string, BoundSession>();
  private readonly pendingStartups = new PendingStartups();
  private readonly bindingGenerations = new BoundedBindingGenerations();
  /** Next sequence per scope. `null` key is the host scope. */
  private readonly sequences = new Map<string | null, number>();
  private readonly admittedRequestIds = new RequestIdTracker();
  /** Per-session and per-adapter chains prevent conflicting lifecycle calls
   * without letting one wedged vendor process block every conversation. */
  private readonly requestChains = new Map<string, Promise<void>>();
  private modelCatalogSequence = 0;
  private readonly modelCatalogCache = new HarnessModelCatalogCache();
  private inFlightBulkInventory: Promise<HarnessInventoryItem[]> | null = null;
  private shuttingDown = false;
  /** Payload-free counter for duplicate request frames. Diagnostics only. */
  private duplicateRequestFrames = 0;
  private readonly now: () => number;
  private readonly turnWatchdogPolicy: TurnWatchdogPolicy;
  /**
   * The Host owns the final terminal writer, so it also serializes all durable
   * frames per session. This prevents a Host settlement from racing an adapter
   * frame already admitted to the bounded outbound arbiter.
   */
  private readonly durableLanes = new Map<string, DurableDeliveryLane>();
  /**
   * Lossless delivery for visible assistant text.
   *
   * It lives here rather than in a pack because the host already owns event
   * sequencing, session lifetime, and the pipe. A pack that had to remember to
   * release its own buffers would leak the first time one forgot, and only the
   * host knows when a session has actually gone.
   */
  private readonly textLane: HarnessTextLane;

  constructor(private readonly options: HarnessHostOptions) {
    for (const adapter of options.adapters) {
      this.adapters.set(adapter.harnessId, adapter);
    }
    this.now = options.now ?? (() => Date.now());
    this.turnWatchdogPolicy = options.turnWatchdogPolicy ?? {
      idleTimeoutMs: HARNESS_TURN_IDLE_TIMEOUT_MS,
      ceilingMs: HARNESS_TURN_CEILING_MS,
    };
    this.textLane = new HarnessTextLane(
      {
        tryEmit: (sessionId, event) => this.admitTransient(sessionId, event),
        ...(options.transport.whenIdle
          ? { whenIdle: () => options.transport.whenIdle!() }
          : {}),
      },
      {
        overflowed: (sessionId, _itemId, bytes, segments) => {
          // Payload-free: how much was abandoned, never what it said. Losing the
          // live tail is visible to a person, so it is never silent here.
          this.diagnose(
            `live text lane overflowed for a session: ${bytes} bytes in ${segments} segments were dropped`,
          );
          this.options.rateTrace?.record({
            harnessId: this.sessions.get(sessionId)?.adapter.harnessId ?? 'unknown',
            deliveryClass: 'transient',
            semanticEventKind: 'message_delta.overflow',
            encodedBytes: bytes,
          });
        },
      },
    );
  }

  get packIds(): string[] {
    return [...this.adapters.keys()];
  }

  /** Requests currently admitted and not yet settled. Bounded by inbound concurrency. */
  get admissionDepth(): number {
    return this.admittedRequestIds.depth;
  }

  /** How many request frames repeated an id that was still in flight. */
  get duplicateRequestFrameCount(): number {
    return this.duplicateRequestFrames;
  }

  /**
   * Handle one inbound line.
   *
   * Never throws: a bad line from the host is a protocol fault to report, not a
   * reason to take down the process that every open conversation depends on.
   */
  async handleLine(line: string): Promise<void> {
    const trimmed = line.trim();
    if (trimmed === '') return;

    const decoded = decodeHostFrame(trimmed);
    if (!decoded.ok) {
      this.diagnose(`rejected frame: ${describeFrameError(decoded.error)}`);
      return;
    }
    await this.handleFrame(decoded.frame);
  }

  /**
   * Release everything this host holds for one session's delivery.
   *
   * One method rather than three call sites' worth of bookkeeping: a session can
   * end through close, rebind, quarantine, or shutdown, and an owner that has to
   * be remembered in four places is an owner that will be forgotten in one.
   */
  private forgetSessionDelivery(sessionId: string): void {
    this.durableLanes.delete(sessionId);
    this.sequences.delete(sessionId);
    this.textLane.forget(sessionId);
    this.options.transport.forgetSession?.(sessionId);
  }

  /** Diagnostics go to stderr through the transport; stdout is protocol only. */
  private diagnose(message: string): void {
    this.options.transport.log(message);
  }

  private async handleFrame(frame: HostToHarnessHost): Promise<void> {
    switch (frame.t) {
      case 'hello':
        await this.handleHello(frame.v);
        return;
      case 'shutdown':
        await this.shutdown();
        return;
      case 'request':
        // Admission is decided on identity alone. Arrival order carries no
        // meaning here: the desktop's reserved priority lane may overtake the
        // ordinary one, so a lower-numbered id legitimately arrives second.
        if (!this.admittedRequestIds.admit(frame.id)) {
          // The in-flight original owns the single response for this id. A
          // competing frame here would settle that caller with the wrong
          // outcome while its real execution continued.
          this.duplicateRequestFrames += 1;
          this.diagnose(`duplicate request id ${frame.id}: original response stands`);
          return;
        }
        try {
          await this.scheduleRequest(frame.id, frame.payload);
        } finally {
          this.admittedRequestIds.settle(frame.id);
        }
        return;
    }
  }

  private scheduleRequest(id: string, request: HarnessRequest): Promise<void> {
    let startup: PendingStartup | undefined;
    try {
      if (!this.shuttingDown && (request.op === 'session.create' || request.op === 'session.resume')) {
        // Live reuse/refusal needs no adapter work or physical reservation.
        if (this.sessions.has(request.sessionId)) return this.handleRequest(id, request);
        this.requireSessionCapacity();
        startup = this.pendingStartups.reserve(request.sessionId);
      }
    } catch (error) {
      return this.fail(id, toFailure(error));
    }
    const execute = () => this.handleRequest(id, request, startup).finally(() => {
      startup?.finish();
      if (startup && !startup.ready) this.pendingStartups.release(startup);
    });
    const key = requestChainKey(request);
    if (key === null) return execute();
    const previous = this.requestChains.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(execute);
    this.requestChains.set(key, next);
    void next.finally(() => {
      if (this.requestChains.get(key) === next) this.requestChains.delete(key);
    });
    return next;
  }

  private async handleHello(hostProtocolVersion: number): Promise<void> {
    if (hostProtocolVersion !== HARNESS_PROTOCOL_VERSION) {
      // A version mismatch is not recoverable by retrying: the two sides would
      // disagree about the meaning of every later frame.
      await this.options.transport.send(
        harnessHost.fatal(
          'Exec and its coding agent host are different versions. Restart Exec to continue.',
        ),
        'urgent',
      );
      return;
    }
    await this.options.transport.send(
      harnessHost.ready(HARNESS_PROTOCOL_VERSION, this.options.hostVersion, this.packIds),
    );
  }

  /**
   * Answer one admitted request exactly once.
   *
   * Every path through this method emits exactly one terminal frame: refusal
   * during shutdown, success, or failure. Silence is not an outcome, because the
   * desktop correlates on id and would otherwise wait for its full deadline and
   * report the application as unavailable.
   *
   * Delivery itself is a transport concern. If the pipe is gone the frame cannot
   * arrive, and the desktop settles every pending caller as disconnected on EOF.
   */
  private async handleRequest(id: string, request: HarnessRequest, startup?: PendingStartup): Promise<void> {
    if (this.shuttingDown) {
      await this.fail(id, {
        code: 'internal_error',
        message: 'Exec is shutting down.',
        retryable: true,
      });
      return;
    }

    const operation = sessionOperationFor(request);
    const harnessId = request.op === 'session.create' || request.op === 'session.resume' ? request.harnessId : '';
    const startedAt = operation ? this.now() : 0;
    let operationRecorded = false;
    let newlyBoundReady: Extract<HarnessResponse, { op: 'session.ready' }> | null = null;
    try {
      const payload = await this.dispatch(request, startup);
      if (payload.op === 'session.ready' && !payload.reused) {
        newlyBoundReady = payload;
      }
      if (operation) {
        this.recordSessionOperation(
          id,
          operation,
          request.op === 'session.resume' && payload.op === 'session.ready' && payload.reused
            ? 'reused'
            : 'ready',
          startedAt, harnessId,
        );
        operationRecorded = true;
      }
      await this.options.transport.send(
        harnessHost.ok(id, payload),
        isUrgentRequest(request) ? 'urgent' : 'ordinary',
      );
      if (newlyBoundReady) {
        const committed = this.sessions.get(newlyBoundReady.binding.sessionId);
        if (
          committed
          && committed.bindingGeneration === newlyBoundReady.binding.bindingGeneration
          && !committed.quarantined
        ) {
          newlyBoundReady = null;
          committed.adapter.bound?.(committed.session);
        }
      }
    } catch (error) {
      if (newlyBoundReady) {
        const leaked = this.sessions.get(newlyBoundReady.binding.sessionId);
        if (leaked && leaked.bindingGeneration === newlyBoundReady.binding.bindingGeneration) {
          await this.quarantineBinding(newlyBoundReady.binding.sessionId, leaked);
        }
      }
      const failure = toFailure(error);
      if (operation && !operationRecorded) {
        this.recordSessionOperation(
          id,
          operation,
          error instanceof SessionAdmissionError ? error.sessionOperationOutcome : failure.code,
          startedAt, harnessId,
        );
      }
      await this.fail(id, failure);
    }
  }

  private async dispatch(request: HarnessRequest, startup?: PendingStartup): Promise<HarnessResponse> {
    switch (request.op) {
      case 'inventory.refresh':
        if (request.harnessId) {
          invalidateLoginShellEnvCache();
          this.modelCatalogCache.invalidate(request.harnessId);
        }
        await prepareLoginShellEnvironment();
        return { op: 'inventory.refresh', items: await this.detect(request.harnessId) };

      case 'models.list': {
        const adapter = this.requireAdapter(request.harnessId);
        await prepareLoginShellEnvironment();
        for (const bound of this.sessions.values()) {
          if (
            !bound.quarantined
            && bound.adapter.harnessId === request.harnessId
            && bound.session.worktreePath === request.worktreePath
            && bound.models.length > 0
          ) {
            return { op: 'models.list', harnessId: request.harnessId, models: bound.models };
          }
        }
        const nowMs = this.now();
        const cached = this.modelCatalogCache.get(request.harnessId, request.worktreePath, nowMs)
          ?? this.modelCatalogCache.get(request.harnessId, '', nowMs);
        if (cached) {
          return { op: 'models.list', harnessId: request.harnessId, models: cached };
        }
        const models = await this.modelCatalogCache.getOrLoad(
          request.harnessId,
          request.worktreePath,
          () => discoverHarnessModels(adapter, request, {
            nextSessionId: () => `model-catalog:${request.harnessId}:${++this.modelCatalogSequence}`,
            forgetSession: (sessionId) => this.forgetSessionDelivery(sessionId),
            inventoryFailure,
          }),
          nowMs,
        );
        return { op: 'models.list', harnessId: request.harnessId, models };
      }

      case 'session.create': {
        customMcpForSession(request, request.harnessId);
        await prepareLoginShellEnvironment();
        this.requireNoLiveBindingForCreate(request);
        if (!startup) throw new AdapterError('internal_error', 'Exec could not safely connect this coding conversation.', true);
        startup.started();
        if (request.sessionMode === 'tool_free_output'
          && (request.planningEnvironment !== undefined || request.mcpToken !== undefined)) {
          throw new AdapterError('invalid_request', 'Private lesson writers cannot receive worker capabilities.');
        }
        const adapter = this.requireAdapter(request.harnessId);
        this.requireTranscriptProtocol(adapter, request.transcriptProtocol);
        if (request.sessionMode === 'tool_free_output' && (
          adapter.supportsToolFreeOutput !== true || (request.transcriptProtocol ?? 'v1') !== 'v1'
        )) {
          throw new AdapterError('unsupported_capability', 'This coding agent cannot run a private lesson writer.');
        }
        const generation = this.nextBindingGeneration(request.sessionId);
        const ready = await adapter.create({
          sessionId: request.sessionId,
          bindingGeneration: generation,
          threadId: request.threadId,
          worktreePath: request.worktreePath,
          modelId: request.modelId,
          transcriptProtocol: request.transcriptProtocol ?? 'v1',
          planningEnvironment: request.planningEnvironment,
          ...(request.mcpToken === undefined ? {} : { mcpToken: request.mcpToken }),
          ...(request.customMcpConfig === undefined ? {} : { customMcpConfig: request.customMcpConfig }),
          ...(request.filePolicy === undefined ? {} : { filePolicy: request.filePolicy }),
          sessionMode: request.sessionMode,
        }).catch((error: unknown) => {
          if (error instanceof AdapterStartupCleanupError) {
            startup.attachReady(adapter, error.cleanupSession, error.cleanupAttempt);
          }
          throw error;
        });
        startup.attachReady(adapter, ready.session);
        if (startup.canceled || this.shuttingDown) {
          await startup.closeReady();
          throw new AdapterError('invalid_request', 'This coding conversation was closed before it connected.', true);
        }
        const result = this.bind(
          adapter,
          request.sessionId,
          request.threadId,
          generation,
          ready,
          identityFromCreate(request, ready.session.nativeSessionId),
          request.sessionMode,
          startup,
        );
        return result;
      }

      case 'session.resume': {
        customMcpForSession(request, request.harnessId);
        await prepareLoginShellEnvironment();
        const admission = this.admitResume(request);
        if (admission.kind === 'existing') return admission.ready;
        if (admission.kind === 'conflict') {
          throw new SessionAdmissionError(
            'identity_conflict',
            'This coding conversation is already connected with different saved details.',
          );
        }

        if (!startup) throw new AdapterError('internal_error', 'Exec could not safely connect this coding conversation.', true);
        startup.started();
        const adapter = this.requireAdapter(request.harnessId);
        this.requireTranscriptProtocol(adapter, request.transcriptProtocol);
        const generation = this.nextBindingGeneration(request.sessionId);
        const resume = {
          sessionId: request.sessionId,
          bindingGeneration: generation,
          threadId: request.threadId,
          worktreePath: request.worktreePath,
          nativeSessionId: request.nativeSessionId,
          modelId: request.modelId,
          transcriptProtocol: request.transcriptProtocol ?? 'v1',
          planningEnvironment: request.planningEnvironment,
          ...(request.mcpToken === undefined ? {} : { mcpToken: request.mcpToken }),
          ...(request.customMcpConfig === undefined ? {} : { customMcpConfig: request.customMcpConfig }),
          ...(request.filePolicy === undefined ? {} : { filePolicy: request.filePolicy }),
        };
        const ready = await adapter.resume(resume).catch((error: unknown) => {
          if (error instanceof AdapterStartupCleanupError) {
            startup.attachReady(adapter, error.cleanupSession, error.cleanupAttempt);
          }
          throw error;
        });
        startup.attachReady(adapter, ready.session);
        if (startup.canceled || this.shuttingDown) {
          await startup.closeReady();
          throw new AdapterError('invalid_request', 'This coding conversation was closed before it connected.', true);
        }
        const result = this.bind(
          adapter,
          request.sessionId,
          request.threadId,
          generation,
          ready,
          identityFromResume(request),
          undefined,
          startup,
        );
        return result;
      }

      case 'session.send': {
        const bound = this.requireSession(request.sessionId);
        // The exact text, byte for byte. This is the one line of code that the
        // whole "Exec is not a coding agent" decision rests on.
        this.beginActiveTurn(bound, request.execTurnId);
        try {
          await bound.adapter.send(bound.session, request.text, {
            execTurnId: request.execTurnId,
            ...(request.effort ? { effort: request.effort } : {}),
          });
        } catch (error) {
          const settlement = this.settleActiveTurn(bound, 'failed', 'dispatch_failed');
          if (settlement) await settlement;
          throw error;
        }
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.inject': {
        const bound = this.requireSession(request.sessionId);
        return dispatchSessionInject(bound, request);
      }

      case 'session.invoke_command': {
        const bound = this.requireSession(request.sessionId);
        if (bound.restrictedOutput) {
          throw new AdapterError('unsupported_capability', 'Private lesson writers cannot run commands.');
        }
        const command = bound.commands.find((candidate) => candidate.id === request.commandId);
        if (!command) {
          throw new AdapterError(
            'invalid_request',
            'That command is no longer available for this agent.',
          );
        }
        if (!command.executable) {
          throw new AdapterError(
            'unsupported_capability',
            'This agent cannot run that command from Exec.',
          );
        }
        if (request.commandSlash !== command.slash) {
          throw new AdapterError(
            'invalid_request',
            'That command is no longer available for this agent.',
          );
        }
        this.beginActiveTurn(bound, request.execTurnId);
        try {
          await bound.adapter.invokeCommand(bound.session, command, request.argumentText, {
            execTurnId: request.execTurnId,
          });
        } catch (error) {
          const settlement = this.settleActiveTurn(bound, 'failed', 'dispatch_failed');
          if (settlement) await settlement;
          throw error;
        }
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.respond': {
        const bound = this.requireSession(request.sessionId);
        if (bound.restrictedOutput) {
          throw new AdapterError('unsupported_capability', 'Private lesson writers cannot answer tool requests.');
        }
        await bound.adapter.respond(bound.session, request.nativeRequestId, request.response);
        if (bound.activeTurn) resumeAfterUserInput(bound.activeTurn, this.now());
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.interrupt': {
        const bound = this.requireSession(request.sessionId);
        await bound.adapter.interrupt(bound.session);
        const settlement = this.settleActiveTurn(bound, 'interrupted', 'interrupted');
        if (settlement) await settlement;
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.reconcile': {
        const bound = this.requireSession(request.sessionId);
        if (bound.restrictedOutput) {
          throw new AdapterError('unsupported_capability', 'Private lesson writers cannot restore history.');
        }
        if (
          bound.capabilities.nativeReconciliation === 'none'
          || !bound.adapter.reconcile
        ) {
          throw new AdapterError(
            'unsupported_capability',
            'This coding agent cannot restore native conversation history.',
          );
        }
        if (
          (bound.activeTurn && bound.activeTurn.execTurnId !== request.execTurnId)
          || bound.settlingTurn
          || bound.reconcileTurnId
        ) {
          throw new AdapterError(
            'invalid_request',
            'This coding conversation is already working.',
          );
        }
        bound.reconcileTurnId = request.execTurnId;
        try {
          await bound.adapter.reconcile(bound.session, request.execTurnId, request.reason, request.nativeTurnId);
        } finally {
          bound.reconcileTurnId = null;
        }
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.close': {
        const pending = this.pendingStartups.get(request.sessionId);
        if (pending) {
          await pending.cancel();
          this.pendingStartups.release(pending);
          this.forgetSessionDelivery(request.sessionId);
          return { op: 'acknowledged', sessionId: request.sessionId };
        }
        // Closing an unknown session is a success, not a failure: after a restart
        // the host may legitimately close something this process never opened.
        const bound = this.sessions.get(request.sessionId);
        if (bound) {
          // The binding is retired only once the adapter has actually shut the
          // session down. Deleting it first made a failed close look like an
          // unknown session on the next attempt, and an unknown session is
          // answered with success - so a caller could be told an agent had
          // stopped while it was still running and still writing files.
          try {
            await bound.adapter.close(bound.session);
          } finally {
            // A turn still open at close was abandoned by the user, not completed.
            // Settle it before the binding is gone so the conversation never
            // persists at `working` with no terminal state, even if the adapter
            // teardown threw.
            const settlement = this.settleActiveTurn(bound, 'interrupted', 'session_closed');
            if (settlement) await settlement;
            await this.drainDurableSession(bound.externalSessionId);
          }
          this.sessions.delete(request.sessionId);
        }
        this.forgetSessionDelivery(request.sessionId);
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.output.get': {
        const bound = this.requireSession(request.sessionId);
        const text = bound.restrictedOutput?.read();
        if (text === null || text === undefined) {
          throw new AdapterError('invalid_request', 'Private lesson output is not available.');
        }
        return { op: 'session.output', sessionId: request.sessionId, text };
      }

      case 'configuration.probe': {
        const adapter = this.requireAdapter(request.harnessId);
        invalidateLoginShellEnvCache();
        this.modelCatalogCache.invalidate(request.harnessId);
        await prepareLoginShellEnvironment();
        return {
          op: 'configuration.probe',
          harnessId: request.harnessId,
          target: await adapter.probeConfiguration(request.targetId),
        };
      }
    }
  }

  /**
   * Detection must never fail the whole refresh because one vendor misbehaved.
   * A harness that throws is reported as an errored item, so the Agents page can
   * show a reason instead of an empty list.
   */
  private async detect(harnessId?: string): Promise<HarnessInventoryItem[]> {
    if (harnessId !== undefined) {
      return this.detectAdapters([this.requireAdapter(harnessId)]);
    }
    if (this.inFlightBulkInventory) {
      return this.inFlightBulkInventory;
    }
    const run = this.detectAdapters([...this.adapters.values()]).finally(() => {
      if (this.inFlightBulkInventory === run) {
        this.inFlightBulkInventory = null;
      }
    });
    this.inFlightBulkInventory = run;
    return run;
  }

  private async detectAdapters(adapters: readonly HarnessAdapter[]): Promise<HarnessInventoryItem[]> {
    const items = await Promise.all(
      adapters.map(async (adapter) => {
        try {
          const item = await adapter.detect({});
          if (item.models.length > 0) {
            this.modelCatalogCache.set(adapter.harnessId, '', item.models, this.now());
          }
          const installationUrl = this.options.installationUrls?.[adapter.harnessId];
          return installationUrl ? { ...item, installationUrl } : item;
        } catch (error) {
          this.diagnose(`detect failed for ${adapter.harnessId}: ${describeError(error)}`);
          return erroredInventoryItem(adapter, toFailure(error).message);
        }
      }),
    );
    return items;
  }

  private async bind(
    adapter: HarnessAdapter,
    externalSessionId: string,
    threadId: string,
    bindingGeneration: number,
    ready: Awaited<ReturnType<HarnessAdapter['create']>>,
    requestedIdentity: LiveBindingIdentity,
    sessionMode?: CreateSessionRequest['sessionMode'],
    startup?: PendingStartup,
  ): Promise<Extract<HarnessResponse, { op: 'session.ready' }>> {
    if (this.sessions.has(externalSessionId)) {
      // Callers must admit before creating a native session. Keep this assertion
      // at the mutation boundary as well so a new lifecycle path cannot silently
      // overwrite the only live binding for an Exec conversation.
      try {
        await adapter.close(ready.session);
      } catch (error) {
        this.diagnose(`close failed for unbound ${adapter.harnessId} session: ${describeError(error)}`);
      }
      throw new AdapterError(
        'internal_error',
        'Exec could not safely connect this coding conversation.',
        true,
      );
    }
    // A new binding generation makes the desktop host forget this session's
    // sequence counter, so the first event of the new binding must be sequence
    // one. Resuming without this reset leaves the counter ahead of what the host
    // expects, which reads as a lost event and quarantines the conversation.
    this.forgetSessionDelivery(externalSessionId);
    const bound: BoundSession = {
      adapter,
      session: ready.session,
      requestedIdentity,
      threadId,
      bindingGeneration,
      commands: sessionMode === 'tool_free_output' ? [] : ready.commands,
      capabilities: ready.capabilities,
      models: ready.models,
      phase: 'ready',
      activeTurn: null,
      settlingTurn: null,
      reconcileTurnId: null,
      externalSessionId,
      restrictedOutput: sessionMode === 'tool_free_output' ? new RestrictedOutput() : null,
      canvasScoped: sessionMode === 'canvas_scoped',
      quarantined: false,
    };
    this.sessions.set(externalSessionId, bound);
    if (ready.models.length > 0) {
      this.modelCatalogCache.set(adapter.harnessId, ready.session.worktreePath, ready.models, this.now());
    }
    // Transfer before callbacks or await: close sees exactly the committed owner.
    if (startup) this.pendingStartups.release(startup);
    return this.readyFrom(bound, externalSessionId, false);
  }

  /**
   * The live map is the Host epoch's authority for one temporary binding key.
   * A matching resume returns its already-bound session. A mismatched request
   * must never reach an adapter because adapters differ in whether a second
   * native resume rejects, replaces, or leaks a process.
   */
  private admitResume(request: Extract<HarnessRequest, { op: 'session.resume' }>): ResumeAdmission {
    const live = this.sessions.get(request.sessionId);
    if (!live) return { kind: 'resume_native' };
    if (live.quarantined) {
      throw new AdapterError(
        'invalid_request',
        'This coding conversation is closing. Close it and try again.',
        true,
      );
    }
    if (!sameResumeIdentity(live, request)) return { kind: 'conflict' };
    return { kind: 'existing', ready: this.readyFrom(live, request.sessionId, true) };
  }

  private readyFrom(
    bound: BoundSession,
    sessionId: string,
    reused: boolean,
  ): Extract<HarnessResponse, { op: 'session.ready' }> {
    return {
      op: 'session.ready',
      reused,
      binding: {
        sessionId,
        threadId: bound.threadId,
        harnessId: bound.adapter.harnessId,
        nativeSessionId: bound.session.nativeSessionId,
        modelId: bound.session.modelId,
        worktreePath: bound.session.worktreePath,
        adapterVersion: bound.adapter.adapterVersion,
        bindingGeneration: bound.bindingGeneration,
        phase: bound.phase,
      },
      capabilities: bound.capabilities,
      models: bound.models,
      commands: bound.commands,
    };
  }

  private recordSessionOperation(
    requestId: string,
    operation: 'session.create' | 'session.resume',
    outcomeCode: HarnessSessionOperationInput['outcomeCode'],
    startedAt: number,
    harnessId: string,
  ): void {
    const durationMs = Math.max(0, this.now() - startedAt);
    this.options.sessionOperationRecorder?.sessionOperation({ operation, outcomeCode, requestId, durationMs });
    recordSessionOperationMetrics(harnessId, operation, outcomeCode, durationMs);
  }

  /**
   * Publish one adapter event.
   *
   * The host, not the adapter, owns sequencing: an adapter that miscounted would
   * make the Rust side reject a whole session's stream.
   */
  emit(
    sessionId: string | null,
    eventId: string,
    event: HarnessEvent,
    bindingGeneration?: number,
    explicitExecTurnId?: string,
    runtime?: HarnessRuntimeEventDraft,
  ): void {
    this.emitAdapterEvent(sessionId, {
      eventId,
      event,
      ...(bindingGeneration === undefined ? {} : { bindingGeneration }),
      ...(explicitExecTurnId === undefined ? {} : { execTurnId: explicitExecTurnId }),
      ...(runtime === undefined ? {} : { runtime }),
    });
  }

  /** Publish one legacy or V1 adapter event with all internal lifecycle facts. */
  private emitAdapterEvent(sessionId: string | null, adapterEvent: EventInput): void {
    const prepared = this.prepareEvent(sessionId, adapterEvent, false);
    if (!prepared) return;
    const { bound, deliveryClass, createFrame, createLine } = prepared;
    const terminalTurn = this.claimAdapterTerminal(bound, adapterEvent);
    if (this.options.transport.sendEvent) {
      const delivery = deliveryClass === 'durable' && sessionId !== null
        ? this.enqueueDurable(sessionId, createLine, isTerminalTurnEvent(adapterEvent.event))
        : this.options.transport.sendEvent(
          deliveryClass,
          sessionId,
          coalescedKeyForEvent(adapterEvent.event),
          createLine,
        );
      void delivery.then((accepted) => {
        this.completeDeliveredAdapterTerminal(bound, terminalTurn, adapterEvent.event);
        if (!accepted && deliveryClass === 'transient') {
          this.diagnose(`dropped transient hint for session ${sessionId ?? 'host'}`);
        }
      }).catch((error: unknown) => {
        // V1 adapters cannot yet await pressure. Failing visibly and stopping the
        // affected binding is safer than silently claiming its transcript is complete.
        this.diagnose(`event delivery stopped for session ${sessionId ?? 'host'}: ${describeError(error)}`);
        if (bound && terminalTurn) {
          void this.recoverRefusedAdapterTerminal(sessionId as string, bound, terminalTurn, error);
        } else if (bound) {
          void this.quarantineBinding(sessionId as string, bound);
        }
      });
    } else {
      const scope = sessionId;
      const sequence = (this.sequences.get(scope) ?? 0) + 1;
      this.sequences.set(scope, sequence);
      const frame = createFrame(sequence);
      if (bound) this.recordRate(bound, deliveryClass, adapterEvent.event, frame);
      void Promise.resolve(this.options.transport.send(frame)).then(() => {
        this.completeDeliveredAdapterTerminal(bound, terminalTurn, adapterEvent.event);
      }).catch((error: unknown) => {
        this.diagnose(`event delivery stopped for session ${sessionId ?? 'host'}: ${describeError(error)}`);
        if (bound && terminalTurn) {
          void this.recoverRefusedAdapterTerminal(sessionId as string, bound, terminalTurn, error);
        } else if (bound) {
          void this.quarantineBinding(sessionId as string, bound);
        }
      });
    }
    if (!terminalTurn) this.settleEventTurn(bound, adapterEvent);
  }

  /**
   * Queue one durable frame behind earlier durable work from this session.
   * The arbiter intentionally permits only one such frame at a time; this lane
   * supplies the missing per-session serialization for Host-owned terminals and
   * V1 adapter emissions that cannot await their own delivery.
   */
  private enqueueDurable(
    sessionId: string,
    createLine: SequencedFrameFactory,
    terminal = false,
  ): Promise<void> {
    const transport = this.options.transport.sendEvent;
    if (!transport) return Promise.reject(new Error('durable delivery requires an event transport'));
    const lane = this.durableLanes.get(sessionId) ?? { tail: Promise.resolve(), queued: 0 };
    const capacity = MAX_QUEUED_DURABLE_EVENTS_PER_SESSION
      + (terminal ? RESERVED_TERMINAL_DELIVERY_SLOTS : 0);
    if (lane.queued >= capacity) {
      return Promise.reject(new Error('durable event delivery is backlogged for this session'));
    }
    this.durableLanes.set(sessionId, lane);
    lane.queued += 1;
    const delivery = lane.tail.then(async () => {
      const accepted = await transport('durable', sessionId, null, createLine);
      if (!accepted) throw new Error('durable event delivery was refused');
    });
    lane.tail = delivery.then(() => undefined, () => undefined);
    return delivery.finally(() => {
      lane.queued -= 1;
      if (lane.queued === 0 && this.durableLanes.get(sessionId) === lane) {
        this.durableLanes.delete(sessionId);
      }
    });
  }

  /** Wait for all already-claimed durable output for this session. */
  private async drainDurableSession(sessionId: string): Promise<void> {
    const lane = this.durableLanes.get(sessionId);
    if (lane) await lane.tail;
  }

  private beginActiveTurn(bound: BoundSession, execTurnId: string): void {
    if (bound.activeTurn !== null || bound.settlingTurn !== null) {
      throw new AdapterError('invalid_request', 'This coding conversation is already working.');
    }
    bound.activeTurn = beginTurnState(execTurnId, this.now());
    bound.restrictedOutput?.begin();
    bound.phase = 'working';
  }

  /**
   * Claim and publish the one Host-synthesized terminal for an active turn.
   *
   * The active-turn slot is cleared before any asynchronous delivery begins.
   * That synchronous claim is the single-writer latch. A late vendor terminal
   * can be observed, but it cannot settle this durable turn a second time.
   */
  private settleActiveTurn(
    bound: BoundSession,
    terminal: SynthesizedTurnTerminal,
    reason: TurnSettlementReason,
  ): Promise<void> | null {
    const active = bound.activeTurn;
    if (!active) return null;
    bound.activeTurn = null;
    bound.settlingTurn = recordTurnSettled(bound.requestedIdentity.harnessId, active, terminal, this.now());
    const settlement = reason === 'session_closed' && terminal === 'interrupted'
      ? abandonedTurnSettlement(active)
      : synthesizedTurnSettlement(active, terminal, reason);
    return this.emitHostSettlement(bound, settlement.eventId, settlement.event, active)
      .then(() => {
        if (bound.phase === 'working') bound.phase = 'idle';
      })
      .finally(() => {
        if (bound.settlingTurn === active) bound.settlingTurn = null;
      });
  }

  /**
   * Deliver the Host's own terminal through the durable path without routing it
   * back through adapter settlement observation. The session may not be
   * forgotten until this promise resolves, or the arbiter can discard the last
   * event for a turn that was already claimed locally.
   */
  private async emitHostSettlement(
    bound: BoundSession,
    eventId: string,
    event: HarnessEvent,
    active: ActiveTurnState,
  ): Promise<void> {
    const prepared = this.prepareEvent(bound.externalSessionId, {
      eventId,
      event,
      bindingGeneration: bound.bindingGeneration,
      execTurnId: active.execTurnId,
      hostSettlement: true,
    }, true);
    if (!prepared) {
      throw new AdapterError('unknown_session', 'This coding conversation is no longer connected.', true);
    }
    if (this.options.transport.sendEvent) {
      await this.enqueueDurable(bound.externalSessionId, prepared.createLine, true);
      return;
    }
    const sequence = (this.sequences.get(bound.externalSessionId) ?? 0) + 1;
    this.sequences.set(bound.externalSessionId, sequence);
    const frame = prepared.createFrame(sequence);
    this.recordRate(bound, 'durable', event, frame);
    await this.options.transport.send(frame);
  }

  /**
   * Settle silent turns against host-owned time. Called by the process timer
   * and directly by deterministic tests.
   */
  sweepTurnWatchdog(now = this.now()): number {
    if (this.shuttingDown) return 0;
    let settled = 0;
    for (const bound of this.sessions.values()) {
      if (bound.quarantined) continue;
      const active = bound.activeTurn;
      if (!active || !watchdogExpired(active, now, this.turnWatchdogPolicy)) continue;
      const settlement = this.settleActiveTurn(bound, 'failed', 'watchdog_expired');
      if (settlement) {
        settled += 1;
        void settlement.catch((error: unknown) => {
          this.diagnose(`watchdog settlement failed: ${describeError(error)}`);
        });
      }
    }
    return settled;
  }

  private nextBindingGeneration(sessionId: string): number {
    return this.bindingGenerations.next(sessionId, new Set(this.sessions.keys()));
  }

  /**
   * Conversations are immutable in the current product model. A distinct
   * replacement lifecycle belongs to the future binding architecture, so a
   * second create must be refused before it can create or orphan a native
   * session.
   */
  private requireNoLiveBindingForCreate(request: Extract<HarnessRequest, { op: 'session.create' }>): void {
    if (this.sessions.has(request.sessionId)) {
      throw new SessionAdmissionError(
        'duplicate_create',
        'This coding conversation is already connected.',
      );
    }
  }

  private requireSessionCapacity(): void {
    if (this.sessions.size + this.pendingStartups.size >= MAX_ACTIVE_HARNESS_SESSIONS) {
      throw new AdapterError(
        'capacity_exhausted',
        'Exec already has the maximum number of coding conversations connected.',
        true,
      );
    }
  }

  private requireTranscriptProtocol(
    adapter: HarnessAdapter,
    protocol: 'v1' | 'v2' | undefined,
  ): void {
    const selected = protocol ?? 'v1';
    const supported = adapter.supportedTranscriptProtocols ?? ['v1'];
    if (!supported.includes(selected)) {
      throw new AdapterError(
        'unsupported_capability',
        'This coding agent does not support that saved conversation format.',
      );
    }
  }

  private recordRate(
    bound: BoundSession,
    deliveryClass: ReturnType<typeof deliveryClassForEvent>,
    event: HarnessEvent,
    frame: HarnessHostToHost,
  ): void {
    this.options.rateTrace?.record({
      harnessId: bound.adapter.harnessId,
      deliveryClass,
      semanticEventKind: event.kind,
      encodedBytes: Buffer.byteLength(encodeFrame(frame), 'utf8') + 1,
    });
  }

  private async quarantineBinding(sessionId: string, bound: BoundSession): Promise<void> {
    if (this.sessions.get(sessionId) !== bound) return;
    // Canvas keeps this same owner in the Host map until its adapter close succeeds.
    if (bound.canvasScoped) {
      if (bound.quarantined) return;
      bound.quarantined = true;
    }
    const settlement = this.settleActiveTurn(bound, 'failed', 'binding_quarantined');
    if (settlement) {
      try {
        await settlement;
      } catch (error) {
        this.diagnose(`binding settlement failed for ${bound.adapter.harnessId}: ${describeError(error)}`);
      }
    }
    await this.drainDurableSession(sessionId);
    if (!bound.canvasScoped) {
      this.sessions.delete(sessionId);
      this.forgetSessionDelivery(sessionId);
    }
    try {
      await bound.adapter.interrupt(bound.session);
    } catch {
      // Close remains mandatory even when the native interrupt fails.
    }
    try {
      await bound.adapter.close(bound.session);
      if (bound.canvasScoped && this.sessions.get(sessionId) === bound) {
        this.sessions.delete(sessionId);
        this.forgetSessionDelivery(sessionId);
      }
    } catch (error) {
      // A failed Canvas close keeps its quarantined owner for a manual session.close.
      this.diagnose(`close failed for ${bound.adapter.harnessId}: ${describeError(error)}`);
    }
  }

  /** Sink an adapter can hold without reaching into the host. */
  eventSink(): AdapterEventSink {
    return (sessionId, event) => this.emitAdapterEvent(sessionId, event);
  }

  /**
   * V2 sink whose type makes durable flow control impossible to mistake for a
   * fire-and-forget callback. Harnesses move to this sink only behind their
   * independent transcript gate.
   */
  flowControlledEventSink(): FlowControlledAdapterEventSink {
    return {
      emitDurable: async (sessionId, event) => {
        await this.emitWithExpectedClass(sessionId, event, 'durable');
      },
      emitCoalesced: (sessionId, event) => {
        void this.emitWithExpectedClass(sessionId, event, 'coalesced').catch((error: unknown) => {
          this.diagnose(`coalesced event stopped: ${describeError(error)}`);
          const bound = sessionId === null ? undefined : this.sessions.get(sessionId);
          if (bound) void this.quarantineBinding(sessionId as string, bound);
        });
      },
      /**
       * Offer one visible text fragment.
       *
       * The frame class stays best effort - the pipe may refuse it - but the
       * text does not. The lane holds what is refused and delivers it in order
       * once the pipe is free, so a pack never has to choose between dropping a
       * fragment and stalling its vendor.
      */
      tryEmitTransient: (sessionId, event) => {
        const deliveryClass = this.deliveryClassForAdapterEvent(event);
        if (deliveryClass !== 'transient') {
          throw new AdapterError('invalid_request', 'The coding agent emitted an invalid event class.');
        }
        this.textLane.deliver(sessionId, event);
        return true;
      },
    };
  }

  /** Offer one prepared transient frame to the pipe. False means it was refused. */
  private admitTransient(sessionId: string | null, event: EventInput): boolean {
    const prepared = this.prepareEvent(sessionId, event, false);
    // A frame for a session that no longer exists is not refused, it is void.
    // Reporting it as refused would make the lane hold it forever.
    if (!prepared) return true;
    if (!this.options.transport.trySendTransient) {
      this.emitAdapterEvent(sessionId, event);
      return true;
    }
    return this.options.transport.trySendTransient(sessionId, prepared.createLine);
  }

  private async emitWithExpectedClass(
    sessionId: string | null,
    adapterEvent: EventInput,
    expected: 'durable' | 'coalesced',
  ): Promise<void> {
    const actual = this.deliveryClassForAdapterEvent(adapterEvent);
    if (actual !== expected) {
      throw new AdapterError('invalid_request', 'The coding agent emitted an invalid event class.');
    }
    // Durable frames outrank transient ones in the arbiter, so a stored message
    // would otherwise overtake the live text it is meant to replace and the
    // remainder would arrive after its own completion. Text first, always.
    //
    // This waits on the pipe, never on a vendor: the durable frame has not been
    // admitted yet, so it cannot be what the lane is waiting to drain behind.
    if (expected === 'durable' && sessionId !== null) {
      await this.textLane.drain(sessionId);
    }
    const prepared = this.prepareEvent(sessionId, adapterEvent, true);
    if (!prepared) return;
    if (!this.options.transport.sendEvent) {
      this.emitAdapterEvent(sessionId, adapterEvent);
      return;
    }
    if (expected === 'durable' && sessionId !== null) {
      const terminalTurn = this.claimAdapterTerminal(prepared.bound, adapterEvent);
      try {
        await this.enqueueDurable(sessionId, prepared.createLine, isTerminalTurnEvent(adapterEvent.event));
        this.completeDeliveredAdapterTerminal(prepared.bound, terminalTurn, adapterEvent.event);
      } catch (error) {
        if (prepared.bound && terminalTurn) {
          await this.recoverRefusedAdapterTerminal(sessionId, prepared.bound, terminalTurn, error);
        }
        throw error;
      }
      if (!terminalTurn) this.settleEventTurn(prepared.bound, adapterEvent);
      return;
    }
    await this.options.transport.sendEvent(
      expected,
      sessionId,
      expected === 'coalesced' ? coalescedKeyForEvent(adapterEvent.event) : null,
      prepared.createLine,
    );
    this.settleEventTurn(prepared.bound, adapterEvent);
  }

  private prepareEvent(
    sessionId: string | null,
    adapterEvent: EventInput,
    strict: boolean,
  ): {
    bound: BoundSession | undefined;
    deliveryClass: ReturnType<typeof deliveryClassForEvent>;
    createFrame: (sequence: number) => HarnessHostToHost;
    createLine: SequencedFrameFactory;
  } | null {
    const found = sessionId === null ? undefined : this.sessions.get(sessionId);
    // A quarantined Canvas owner resolves like an unknown session, except for the Host's
    // own settlement, so a dying child cannot publish into it.
    const bound = found?.quarantined === true && adapterEvent.hostSettlement !== true ? undefined : found;
    if (sessionId !== null && !bound) {
      if (strict) {
        throw new AdapterError('unknown_session', 'This coding conversation is no longer connected.', true);
      }
      this.diagnose(`dropped event for unknown session ${sessionId}`);
      return null;
    }
    const eventGeneration = adapterEvent.bindingGeneration ?? bound?.bindingGeneration;
    if (bound && eventGeneration !== bound.bindingGeneration) {
      if (strict) {
        throw new AdapterError('unknown_session', 'This coding conversation changed while it was being prepared.', true);
      }
      // Name the relationship and carry both counters: which side is ahead is the
      // whole diagnosis, and neither number contains user content.
      const relation = (eventGeneration ?? 0) < bound.bindingGeneration
        ? 'stale binding'
        : 'unobserved binding';
      this.diagnose(
        `dropped event for ${relation} of session ${sessionId}`
          + ` (event ${String(eventGeneration)}, active ${bound.bindingGeneration})`,
      );
      return null;
    }
    if (bound && adapterEvent.event.kind === 'commands_changed') {
      bound.commands = bound.restrictedOutput ? [] : adapterEvent.event.commands;
    }
    if (bound && adapterEvent.event.kind === 'models_changed') {
      bound.models = adapterEvent.event.models;
      if (adapterEvent.event.models.length > 0) {
        this.modelCatalogCache.set(
          bound.adapter.harnessId,
          bound.session.worktreePath,
          adapterEvent.event.models,
          this.now(),
        );
      }
    }
    if (bound && adapterEvent.event.kind === 'phase_changed') {
      bound.phase = adapterEvent.event.phase;
    }
    if (
      bound
      && adapterEvent.event.kind === 'turn'
      && adapterEvent.event.status !== 'started'
      && bound.activeTurn === null
      && bound.reconcileTurnId === null
      && adapterEvent.hostSettlement !== true
    ) {
      // The active-turn slot is the terminal writer latch. A delayed native
      // terminal after a real or synthesized terminal must not create a second
      // durable outcome for the same Exec turn.
      this.diagnose(`ignored late terminal for settled session ${sessionId}`);
      return null;
    }
    bound?.restrictedOutput?.observe(adapterEvent.event, bound.activeTurn !== null);
    const execTurnId = bound && eventOwnsTurn(adapterEvent.event)
      ? this.resolveEventTurnId(bound, adapterEvent)
      : undefined;
    const deliveryClass = this.deliveryClassForAdapterEvent(adapterEvent);
    const observedAt = this.now();
    this.observeTurnProgress(bound, adapterEvent, observedAt);
    // Every adapter and both transcript protocols pass here, so a blank tool
    // name is stopped once, before the wire, rather than in each pack.
    const event = withUsableTitle(adapterEvent.event);
    const runtimeDraft = adapterEvent.runtime ?? runtimeEventDraftFromLegacy(event);
    const runtime = bound === undefined
      ? undefined
      : createHarnessRuntimeEvent({
        eventId: adapterEvent.eventId,
        harnessId: bound.requestedIdentity.harnessId,
        threadId: bound.threadId,
        createdAt: observedAt,
        draft: {
          type: runtimeDraft.type,
          ...(execTurnId === undefined ? {} : { turnId: execTurnId }),
          ...(runtimeDraft.itemId === undefined ? {} : { itemId: runtimeDraft.itemId }),
          ...(runtimeDraft.requestId === undefined ? {} : { requestId: runtimeDraft.requestId }),
          payload: runtimeDraft.payload,
          ...(runtimeDraft.raw === undefined ? {} : { raw: runtimeDraft.raw }),
        },
      });
    const createFrame = (sequence: number) => harnessHost.event(
      adapterEvent.eventId,
      sessionId,
      sequence,
      observedAt,
      event,
      execTurnId,
      eventGeneration,
      runtime,
    );
    const createLine = (sequence: number) => {
      const frame = createFrame(sequence);
      if (bound) this.recordRate(bound, deliveryClass, event, frame);
      return encodeFrame(frame);
    };
    return { bound, deliveryClass, createFrame, createLine };
  }

  private settleEventTurn(bound: BoundSession | undefined, adapterEvent: EventInput): void {
    const active = bound?.activeTurn;
    if (!bound || !active) return;
    if (adapterEvent.bindingExit !== undefined) {
      const terminal = adapterEvent.bindingExit === 'idle_return' ? 'interrupted' : 'failed';
      const settlement = this.settleActiveTurn(bound, terminal, adapterEvent.bindingExit);
      if (settlement) {
        void settlement.catch((error: unknown) => {
          this.diagnose(`binding-exit settlement failed: ${describeError(error)}`);
        });
      }
      return;
    }
    const { event } = adapterEvent;
    if (event.kind !== 'turn') return;
    if (event.status === 'started') {
      // Capture the native identity so a later synthesized terminal can carry the
      // real turn id rather than an invented one.
      active.nativeTurnId = event.nativeTurnId;
      return;
    }
    // Terminal ownership is claimed before the asynchronous delivery starts,
    // then completed only after the durable sink accepts the event.
    this.claimAdapterTerminal(bound, adapterEvent);
  }

  /**
   * Claim a real adapter terminal without declaring it durable yet.
   *
   * `settlingTurn` preserves the single-writer latch while the durable sink is
   * pending, and gives a refusal a stable turn identity for one host-owned
   * failed settlement.
   */
  private claimAdapterTerminal(bound: BoundSession | undefined, adapterEvent: EventInput): ActiveTurnState | null {
    if (!bound || !isTerminalTurnEvent(adapterEvent.event)) return null;
    const active = bound.activeTurn;
    if (!active) return null;
    bound.activeTurn = null;
    bound.settlingTurn = active;
    return active;
  }

  private completeDeliveredAdapterTerminal(
    bound: BoundSession | undefined,
    active: ActiveTurnState | null,
    event: HarnessEvent,
  ): void {
    if (!bound || !active || bound.settlingTurn !== active) return;
    recordAdapterTurnSettled(bound.requestedIdentity.harnessId, active, event, this.now());
    bound.settlingTurn = null;
    if (bound.phase === 'working') bound.phase = 'idle';
  }

  /** Retry one refused real terminal through the host-owned durable terminal. */
  private async recoverRefusedAdapterTerminal(
    sessionId: string,
    bound: BoundSession,
    active: ActiveTurnState,
    initialError: unknown,
  ): Promise<void> {
    if (this.sessions.get(sessionId) !== bound || bound.settlingTurn !== active) return;
    this.diagnose(`native terminal delivery refused for session ${sessionId}: ${describeError(initialError)}`);
    const settlement = synthesizedTurnSettlement(active, 'failed', 'binding_quarantined');
    try {
      await this.emitHostSettlement(bound, settlement.eventId, settlement.event, active);
      this.completeDeliveredAdapterTerminal(bound, active, settlement.event);
    } catch (error) {
      this.diagnose(`fallback terminal delivery stopped for session ${sessionId}: ${describeError(error)}`);
      recordTurnSettled(bound.requestedIdentity.harnessId, active, 'failed', this.now());
      await this.quarantineBinding(sessionId, bound);
    }
  }

  /**
   * The transitional task carrier is a legacy `usage` event to keep old
   * renderers silent. Its canonical runtime projection is nevertheless
   * durable task state, so it cannot share normal usage coalescing.
   */
  private deliveryClassForAdapterEvent(
    adapterEvent: EventInput,
  ): ReturnType<typeof deliveryClassForEvent> {
    if (adapterEvent.runtime?.type.startsWith('task.')) return 'durable';
    return deliveryClassForEvent(adapterEvent.event);
  }

  /** Capture only useful accepted work as watchdog progress. */
  private observeTurnProgress(
    bound: BoundSession | undefined,
    adapterEvent: EventInput,
    observedAt: number,
  ): void {
    const active = bound?.activeTurn;
    if (!active) return;
    // Unsupported vendor frames are recorded as an activity warning for
    // visibility, not proof that useful work advanced. A noisy new protocol
    // must not keep a stranded turn alive indefinitely.
    if (
      adapterEvent.runtime?.type === 'runtime.warning'
      || adapterEvent.runtime?.type === 'runtime.error'
      || adapterEvent.runtime?.type.startsWith('task.')
    ) return;
    const { event } = adapterEvent;
    if (event.kind === 'approval_request' || event.kind === 'question') {
      waitForUser(active);
      return;
    }
    if (event.kind === 'turn' && event.status === 'started') {
      recordTurnProgress(active, observedAt);
      return;
    }
    if (isTurnProgressEvent(event)) recordTurnProgress(active, observedAt);
  }

  private resolveEventTurnId(bound: BoundSession, event: EventInput): string | undefined {
    const hostTurnId = bound.activeTurn?.execTurnId
      ?? (event.hostSettlement ? bound.settlingTurn?.execTurnId : undefined)
      ?? bound.reconcileTurnId
      ?? undefined;
    if (event.execTurnId && event.execTurnId !== hostTurnId) {
      throw new AdapterError(
        'invalid_request',
        'The coding agent emitted output for a turn it does not own.',
      );
    }
    return event.execTurnId ?? hostTurnId;
  }

  /**
   * Close every session, then stop accepting work.
   *
   * One adapter refusing to close must not prevent the others from closing, or a
   * single wedged vendor process would keep the whole host alive until the Rust
   * watchdog killed the tree.
   */
  async shutdown(): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    invalidateLoginShellEnvCache();
    const bound = [...this.sessions.values()];
    const pending = [...this.pendingStartups.values()];
    await Promise.all(
      [...pending.map(async (entry) => {
        try {
          await entry.cancel();
          this.pendingStartups.release(entry);
        } catch (error) {
          this.diagnose(`close failed for pending coding conversation: ${describeError(error)}`);
        }
      }), ...bound.map(async (entry) => {
        const settlement = this.settleActiveTurn(entry, 'interrupted', 'host_shutdown');
        try {
          await entry.adapter.close(entry.session);
        } catch (error) {
          this.diagnose(
            `close failed for ${entry.adapter.harnessId}: ${describeError(error)}`,
          );
        } finally {
          if (settlement) {
            try {
              await settlement;
            } catch (error) {
              this.diagnose(
                `shutdown settlement failed for ${entry.adapter.harnessId}: ${describeError(error)}`,
              );
            }
          }
          await this.drainDurableSession(entry.externalSessionId);
          if (this.sessions.get(entry.externalSessionId) === entry) {
            this.sessions.delete(entry.externalSessionId);
            this.forgetSessionDelivery(entry.externalSessionId);
          }
        }
      })],
    );
    this.sequences.clear();
    this.bindingGenerations.clear();
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  private requireAdapter(harnessId: string): HarnessAdapter {
    const adapter = this.adapters.get(harnessId);
    if (!adapter) {
      throw new AdapterError('unknown_harness', 'Exec does not support that coding agent.');
    }
    return adapter;
  }

  private requireSession(sessionId: string): BoundSession {
    const bound = this.sessions.get(sessionId);
    if (!bound || bound.quarantined) {
      throw new AdapterError(
        'unknown_session',
        'That conversation is no longer connected to its coding agent.',
        true,
      );
    }
    return bound;
  }

  private async fail(id: string, error: HarnessFailure): Promise<void> {
    await this.options.transport.send(harnessHost.failed(id, error), 'urgent');
  }
}

function isUrgentRequest(request: HarnessRequest): boolean {
  return request.op === 'session.interrupt'
    || request.op === 'session.inject'
    || request.op === 'session.close'
    || request.op === 'session.respond';
}

/**
 * Tracks the request ids currently being handled.
 *
 * Identity is the only input. An earlier implementation compared `r<number>`
 * ids against a high-water mark, on the assumption that the desktop writes ids
 * in numeric order. The reserved priority lane overtakes the ordinary lane by
 * design. A legitimately reordered id was therefore misread as a replay and
 * dropped without a response, which stranded its caller and produced a false
 * "Exec needs to restart" surface.
 *
 * Suppression is exact for the whole process lifetime, because a true duplicate
 * must never execute twice, and a second `session.send` would repeat the user's
 * message to their coding agent. Memory stays bounded without an arbitrary
 * capacity constant by relying on two producer-side invariants: an id is
 * committed only when its frame is accepted by the writer, and priority bursts
 * are bounded so every earlier normal frame eventually arrives. Delivery can
 * still be reordered, but it cannot leave a permanent numeric gap.
 *
 * ```text
 *   floor = every r<=floor has been admitted
 *   window = admitted ids above the floor, held only until the floor catches up
 *
 *   admit r3 -> window {3}            floor 0   (r1, r2 still in flight)
 *   admit r1 -> window {1,3} -> {3}   floor 1
 *   admit r2 -> window {2,3} -> {}    floor 3   <- collapses as gaps fill
 * ```
 *
 * The window therefore tracks the reordering distance, not the request count.
 */
const NONSTANDARD_ID_LIMIT = 4_096;

class RequestIdTracker {
  private readonly inFlight = new Set<string>();
  /** Every numeric id at or below this value has already been accounted for. */
  private floor = 0;
  /** Admitted numeric ids above the floor, retained until the floor passes them. */
  private readonly admittedAboveFloor = new Set<number>();
  /** Ids that are not desktop-allocated, such as test and diagnostic clients. */
  private readonly admittedNonstandard = new Set<string>();

  /**
   * False when this id was already admitted, whether it is still running or has
   * already settled. The caller must then neither execute nor respond: the
   * original owns the single response for that id.
   */
  admit(id: string): boolean {
    if (this.inFlight.has(id)) return false;

    const ordinal = parseRequestOrdinal(id);
    if (ordinal === null) {
      if (this.admittedNonstandard.has(id)) return false;
      // Production request ids are `r<n>`. Keep diagnostic/test clients bounded
      // without ever forgetting an id and thereby allowing it to execute twice.
      if (this.admittedNonstandard.size >= NONSTANDARD_ID_LIMIT) return false;
      this.admittedNonstandard.add(id);
    } else {
      if (ordinal <= this.floor || this.admittedAboveFloor.has(ordinal)) return false;
      this.admittedAboveFloor.add(ordinal);
      this.advanceFloor();
    }

    this.inFlight.add(id);
    return true;
  }

  /** Release the in-flight slot. Admission history is deliberately retained. */
  settle(id: string): void {
    this.inFlight.delete(id);
  }

  /** Requests admitted and not yet settled. */
  get depth(): number {
    return this.inFlight.size;
  }

  /** Numeric ids retained above the floor, for bounded-memory assertions. */
  get windowSize(): number {
    return this.admittedAboveFloor.size;
  }

  private advanceFloor(): void {
    while (this.admittedAboveFloor.delete(this.floor + 1)) this.floor += 1;
  }
}

/** The desktop's `r<n>` allocation, or null for any other client's id shape. */
function parseRequestOrdinal(id: string): number | null {
  const matched = /^r([1-9][0-9]*)$/u.exec(id);
  if (!matched) return null;
  const value = Number(matched[1]);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Creates and resumes contend on adapter startup, while work that mutates one
 * native conversation remains ordered only with that same conversation.
 * Interrupt and close deliberately bypass the chain so cancellation cannot sit
 * behind a wedged turn.
 */
function requestChainKey(request: HarnessRequest): string | null {
  switch (request.op) {
    case 'session.create':
    case 'session.resume':
    case 'models.list':
      return `adapter:${request.harnessId}`;
    case 'session.send':
    case 'session.invoke_command':
    case 'session.respond':
    case 'session.reconcile':
    case 'session.output.get':
      return `session:${request.sessionId}`;
    case 'inventory.refresh':
    case 'session.inject':
    case 'session.interrupt':
    case 'session.close':
    case 'configuration.probe':
      return null;
  }
}

function sessionOperationFor(request: HarnessRequest): 'session.create' | 'session.resume' | null {
  return request.op === 'session.create' || request.op === 'session.resume' ? request.op : null;
}

/** Compare only the immutable Rust-owned identity captured at Host bind time. */
function sameResumeIdentity(
  bound: BoundSession,
  request: Extract<HarnessRequest, { op: 'session.resume' }>,
): boolean {
  const identity = bound.requestedIdentity;
  return identity.harnessId === request.harnessId
    && identity.threadId === request.threadId
    && identity.worktreePath === request.worktreePath
    && identity.nativeSessionId === request.nativeSessionId
    && identity.transcriptProtocol === (request.transcriptProtocol ?? 'v1');
}

function identityFromCreate(
  request: Extract<HarnessRequest, { op: 'session.create' }>,
  nativeSessionId: string | null,
): LiveBindingIdentity {
  return {
    harnessId: request.harnessId,
    threadId: request.threadId,
    worktreePath: request.worktreePath,
    nativeSessionId,
    transcriptProtocol: request.transcriptProtocol ?? 'v1',
  };
}

function identityFromResume(
  request: Extract<HarnessRequest, { op: 'session.resume' }>,
): LiveBindingIdentity {
  return {
    harnessId: request.harnessId,
    threadId: request.threadId,
    worktreePath: request.worktreePath,
    nativeSessionId: request.nativeSessionId,
    transcriptProtocol: request.transcriptProtocol ?? 'v1',
  };
}

function eventOwnsTurn(event: HarnessEvent): boolean {
  return event.kind !== 'commands_changed'
    && event.kind !== 'models_changed'
    && event.kind !== 'inventory_changed';
}

function isTurnProgressEvent(event: HarnessEvent): boolean {
  switch (event.kind) {
    case 'message_delta':
    case 'reasoning_delta':
    case 'message_completed':
    case 'item_upsert':
    case 'activity':
    case 'usage':
      return true;
    case 'approval_request':
    case 'question':
    case 'error':
    case 'phase_changed':
    case 'turn':
    case 'commands_changed':
    case 'models_changed':
    case 'inventory_changed':
      return false;
  }
}

/** The one reserved Host lane slot is only for a terminal turn outcome. */
function isTerminalTurnEvent(event: HarnessEvent): boolean {
  return event.kind === 'turn' && event.status !== 'started';
}

function coalescedKeyForEvent(event: HarnessEvent): CoalescedStateKey | null {
  switch (event.kind) {
    case 'phase_changed': return 'phase';
    case 'commands_changed': return 'commands';
    case 'models_changed': return 'models';
    case 'usage': return 'usage';
    case 'inventory_changed': return 'inventory';
    default: return null;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function inventoryFailure(item: HarnessInventoryItem): AdapterError {
  const message = item.readinessDetail ?? `${item.displayName} is not ready to list models.`;
  switch (item.readiness) {
    case 'not_installed':
      return new AdapterError('not_installed', message);
    case 'needs_sign_in':
      return new AdapterError('needs_sign_in', message, true);
    case 'incompatible':
      return new AdapterError('incompatible_version', message);
    case 'error':
      return new AdapterError('internal_error', message, true);
    case 'ready':
      return new AdapterError('internal_error', message, true);
  }
}

/**
 * Turn any thrown value into a user-safe failure.
 *
 * An unexpected exception becomes a generic message on purpose: an internal
 * error string can contain a path, a command line, or a token, and none of those
 * may reach the renderer.
 */
function toFailure(error: unknown): HarnessFailure {
  if (error instanceof AdapterError) {
    return { code: error.code, message: error.message, retryable: error.retryable };
  }
  return {
    code: 'internal_error',
    message: 'Exec could not complete that request with this coding agent.',
    retryable: true,
  };
}

/** A detected-but-broken harness, so the UI can explain instead of omitting. */
function erroredInventoryItem(adapter: HarnessAdapter, detail: string): HarnessInventoryItem {
  return {
    harnessId: adapter.harnessId,
    displayName: adapter.harnessId,
    tier: 'A',
    detected: false,
    readiness: 'error',
    readinessDetail: detail,
    capabilities: {
      authentication: 'none',
      modelSelection: 'none',
      commandDiscovery: 'none',
      executableCommands: false,
      approvals: 'none',
      persistentSessions: false,
      interrupt: false,
      questions: false,
      pluginsOrExtensions: false,
      terminalAssistantContract: 'optional',
      nativeReconciliation: 'none',
    },
    configuration: [],
    adapterVersion: adapter.adapterVersion,
    models: [],
  };
}
