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
  HarnessRequest,
  HarnessResponse,
  HostToHarnessHost,
} from './protocol.js';
import type {
  AdapterEvent,
  AdapterSession,
  FlowControlledAdapterEventSink,
  HarnessAdapter,
} from './adapter.js';
import { AdapterError } from './adapter.js';
import { deliveryClassForEvent, type HarnessRateTraceSink } from './rateTrace.js';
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
  forgetSession?(sessionId: string): void;
  /** Diagnostics. Never protocol; never user text or secrets. */
  log(message: string): void;
}

interface BoundSession {
  readonly adapter: HarnessAdapter;
  readonly session: AdapterSession;
  readonly threadId: string;
  readonly bindingGeneration: number;
  readonly capabilities: HarnessCapabilities;
  commands: HarnessCommand[];
  activeTurn: { execTurnId: string; terminalObserved: boolean } | null;
  reconcileTurnId: string | null;
}

type EventInput = Omit<AdapterEvent, 'bindingGeneration'> & {
  readonly bindingGeneration?: number;
};

export interface HarnessHostOptions {
  readonly hostVersion: string;
  readonly adapters: readonly HarnessAdapter[];
  /** Pack-owned official setup pages, keyed by the same audited registry id. */
  readonly installationUrls?: Readonly<Record<string, string>>;
  readonly transport: HostTransport;
  readonly rateTrace?: HarnessRateTraceSink;
  /** Injected for deterministic event timestamps in tests. */
  readonly now?: () => number;
}

export class HarnessHost {
  private readonly adapters = new Map<string, HarnessAdapter>();
  private readonly sessions = new Map<string, BoundSession>();
  private readonly bindingGenerations = new Map<string, number>();
  /** Next sequence per scope. `null` key is the host scope. */
  private readonly sequences = new Map<string | null, number>();
  private readonly admittedRequestIds = new RequestIdTracker();
  /** Per-session and per-adapter chains prevent conflicting lifecycle calls
   * without letting one wedged vendor process block every conversation. */
  private readonly requestChains = new Map<string, Promise<void>>();
  private modelCatalogSequence = 0;
  private shuttingDown = false;
  /** Payload-free counter for duplicate request frames. Diagnostics only. */
  private duplicateRequestFrames = 0;
  private readonly now: () => number;

  constructor(private readonly options: HarnessHostOptions) {
    for (const adapter of options.adapters) {
      this.adapters.set(adapter.harnessId, adapter);
    }
    this.now = options.now ?? (() => Date.now());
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
    const key = requestChainKey(request);
    if (key === null) return this.handleRequest(id, request);
    const previous = this.requestChains.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.handleRequest(id, request));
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
  private async handleRequest(id: string, request: HarnessRequest): Promise<void> {
    if (this.shuttingDown) {
      await this.fail(id, {
        code: 'internal_error',
        message: 'Exec is shutting down.',
        retryable: true,
      });
      return;
    }

    try {
      const payload = await this.dispatch(request);
      await this.options.transport.send(
        harnessHost.ok(id, payload),
        isUrgentRequest(request) ? 'urgent' : 'ordinary',
      );
    } catch (error) {
      await this.fail(id, toFailure(error));
    }
  }

  private async dispatch(request: HarnessRequest): Promise<HarnessResponse> {
    switch (request.op) {
      case 'inventory.refresh':
        return { op: 'inventory.refresh', items: await this.detect(request.harnessId) };

      case 'models.list': {
        const adapter = this.requireAdapter(request.harnessId);
        const inventory = await adapter.detect({});
        if (inventory.readiness !== 'ready') {
          throw inventoryFailure(inventory);
        }
        if (
          inventory.capabilities.modelSelection === 'none'
          || inventory.capabilities.modelSelection === 'native_default_only'
        ) {
          return { op: 'models.list', harnessId: request.harnessId, models: [] };
        }

        // Several native APIs expose their catalog only after initialization.
        // Use a short-lived, unbound adapter session: it never enters the Host
        // router or SQLite and is always closed before this request completes.
        const sessionId = `model-catalog:${request.harnessId}:${++this.modelCatalogSequence}`;
        const ready = await adapter.create({
          sessionId,
          bindingGeneration: 0,
          threadId: request.threadId,
          worktreePath: request.worktreePath,
          transcriptProtocol: 'v1',
        });
        try {
          return { op: 'models.list', harnessId: request.harnessId, models: ready.models };
        } finally {
          await adapter.close(ready.session);
          this.options.transport.forgetSession?.(sessionId);
        }
      }

      case 'session.create': {
        this.requireSessionCapacity();
        const adapter = this.requireAdapter(request.harnessId);
        this.requireTranscriptProtocol(adapter, request.transcriptProtocol);
        const generation = this.nextBindingGeneration(request.sessionId);
        const ready = await adapter.create({
          sessionId: request.sessionId,
          bindingGeneration: generation,
          threadId: request.threadId,
          worktreePath: request.worktreePath,
          modelId: request.modelId,
          transcriptProtocol: request.transcriptProtocol ?? 'v1',
        });
        return this.bind(adapter, request.sessionId, request.threadId, generation, ready);
      }

      case 'session.resume': {
        this.requireSessionCapacity();
        const adapter = this.requireAdapter(request.harnessId);
        this.requireTranscriptProtocol(adapter, request.transcriptProtocol);
        const generation = this.nextBindingGeneration(request.sessionId);
        const ready = await adapter.resume({
          sessionId: request.sessionId,
          bindingGeneration: generation,
          threadId: request.threadId,
          worktreePath: request.worktreePath,
          nativeSessionId: request.nativeSessionId,
          modelId: request.modelId,
          transcriptProtocol: request.transcriptProtocol ?? 'v1',
        });
        return this.bind(adapter, request.sessionId, request.threadId, generation, ready);
      }

      case 'session.send': {
        const bound = this.requireSession(request.sessionId);
        // The exact text, byte for byte. This is the one line of code that the
        // whole "Exec is not a coding agent" decision rests on.
        this.beginActiveTurn(bound, request.execTurnId);
        try {
          await bound.adapter.send(bound.session, request.text, {
            execTurnId: request.execTurnId,
          });
        } catch (error) {
          bound.activeTurn = null;
          throw error;
        }
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.invoke_command': {
        const bound = this.requireSession(request.sessionId);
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
          bound.activeTurn = null;
          throw error;
        }
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.respond': {
        const bound = this.requireSession(request.sessionId);
        await bound.adapter.respond(bound.session, request.nativeRequestId, request.response);
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.interrupt': {
        const bound = this.requireSession(request.sessionId);
        await bound.adapter.interrupt(bound.session);
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.reconcile': {
        const bound = this.requireSession(request.sessionId);
        if (
          bound.capabilities.nativeReconciliation === 'none'
          || !bound.adapter.reconcile
        ) {
          throw new AdapterError(
            'unsupported_capability',
            'This coding agent cannot restore native conversation history.',
          );
        }
        if (bound.activeTurn || bound.reconcileTurnId) {
          throw new AdapterError(
            'invalid_request',
            'This coding conversation is already working.',
          );
        }
        bound.reconcileTurnId = request.execTurnId;
        try {
          await bound.adapter.reconcile(bound.session, request.execTurnId, request.reason);
        } finally {
          bound.reconcileTurnId = null;
        }
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'session.close': {
        // Closing an unknown session is a success, not a failure: after a restart
        // the host may legitimately close something this process never opened.
        const bound = this.sessions.get(request.sessionId);
        if (bound) {
          this.sessions.delete(request.sessionId);
          this.sequences.delete(request.sessionId);
          await bound.adapter.close(bound.session);
        }
        this.options.transport.forgetSession?.(request.sessionId);
        return { op: 'acknowledged', sessionId: request.sessionId };
      }

      case 'configuration.probe': {
        const adapter = this.requireAdapter(request.harnessId);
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
    const adapters = harnessId ? [this.requireAdapter(harnessId)] : [...this.adapters.values()];
    const items = await Promise.all(
      adapters.map(async (adapter) => {
        try {
          const item = await adapter.detect({});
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

  private bind(
    adapter: HarnessAdapter,
    externalSessionId: string,
    threadId: string,
    bindingGeneration: number,
    ready: Awaited<ReturnType<HarnessAdapter['create']>>,
  ): HarnessResponse {
    // A new binding generation makes the desktop host forget this session's
    // sequence counter, so the first event of the new binding must be sequence
    // one. Resuming without this reset leaves the counter ahead of what the host
    // expects, which reads as a lost event and quarantines the conversation.
    this.sequences.delete(externalSessionId);
    this.options.transport.forgetSession?.(externalSessionId);
    this.sessions.set(externalSessionId, {
      adapter,
      session: ready.session,
      threadId,
      bindingGeneration,
      commands: ready.commands,
      capabilities: ready.capabilities,
      activeTurn: null,
      reconcileTurnId: null,
    });
    adapter.bound?.(ready.session);
    return {
      op: 'session.ready',
      binding: {
        sessionId: externalSessionId,
        threadId,
        harnessId: adapter.harnessId,
        nativeSessionId: ready.session.nativeSessionId,
        modelId: ready.session.modelId,
        worktreePath: ready.session.worktreePath,
        adapterVersion: adapter.adapterVersion,
        bindingGeneration,
        phase: 'ready',
      },
      capabilities: ready.capabilities,
      models: ready.models,
      commands: ready.commands,
    };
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
  ): void {
    const prepared = this.prepareEvent(sessionId, {
      eventId,
      event,
      ...(bindingGeneration === undefined ? {} : { bindingGeneration }),
      ...(explicitExecTurnId === undefined ? {} : { execTurnId: explicitExecTurnId }),
    }, false);
    if (!prepared) return;
    const { bound, deliveryClass, createFrame, createLine } = prepared;
    if (this.options.transport.sendEvent) {
      void this.options.transport.sendEvent(
        deliveryClass,
        sessionId,
        coalescedKeyForEvent(event),
        createLine,
      ).then((accepted) => {
        if (!accepted && deliveryClass === 'transient') {
          this.diagnose(`dropped transient hint for session ${sessionId ?? 'host'}`);
        }
      }).catch((error: unknown) => {
        // V1 adapters cannot yet await pressure. Failing visibly and stopping the
        // affected binding is safer than silently claiming its transcript is complete.
        this.diagnose(`event delivery stopped for session ${sessionId ?? 'host'}: ${describeError(error)}`);
        if (bound) void this.quarantineBinding(sessionId as string, bound);
      });
    } else {
      const scope = sessionId;
      const sequence = (this.sequences.get(scope) ?? 0) + 1;
      this.sequences.set(scope, sequence);
      const frame = createFrame(sequence);
      if (bound) this.recordRate(bound, deliveryClass, event, frame);
      void Promise.resolve(this.options.transport.send(frame)).catch((error: unknown) => {
        this.diagnose(`event delivery stopped for session ${sessionId ?? 'host'}: ${describeError(error)}`);
        if (bound) void this.quarantineBinding(sessionId as string, bound);
      });
    }
    this.settleEventTurn(bound, event);
  }

  private beginActiveTurn(bound: BoundSession, execTurnId: string): void {
    if (bound.activeTurn !== null) {
      throw new AdapterError('invalid_request', 'This coding conversation is already working.');
    }
    bound.activeTurn = { execTurnId, terminalObserved: false };
  }

  private nextBindingGeneration(sessionId: string): number {
    const generation = (this.bindingGenerations.get(sessionId) ?? 0) + 1;
    this.bindingGenerations.set(sessionId, generation);
    return generation;
  }

  private requireSessionCapacity(): void {
    if (this.sessions.size >= MAX_ACTIVE_HARNESS_SESSIONS) {
      throw new AdapterError(
        'invalid_request',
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
    this.sessions.delete(sessionId);
    this.sequences.delete(sessionId);
    this.options.transport.forgetSession?.(sessionId);
    try {
      await bound.adapter.interrupt(bound.session);
    } catch {
      // Close remains mandatory even when the native interrupt fails.
    }
    try {
      await bound.adapter.close(bound.session);
    } catch (error) {
      this.diagnose(`close failed for ${bound.adapter.harnessId}: ${describeError(error)}`);
    }
  }

  /** Sink an adapter can hold without reaching into the host. */
  eventSink(): (
    sessionId: string | null,
    event: { eventId: string; bindingGeneration: number; event: HarnessEvent },
  ) => void {
    return (sessionId, { eventId, bindingGeneration, event }) =>
      this.emit(sessionId, eventId, event, bindingGeneration);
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
      tryEmitTransient: (sessionId, event) => {
        const deliveryClass = deliveryClassForEvent(event.event);
        if (deliveryClass !== 'transient') {
          throw new AdapterError('invalid_request', 'The coding agent emitted an invalid event class.');
        }
        const prepared = this.prepareEvent(sessionId, event, false);
        if (!prepared) return false;
        if (!this.options.transport.trySendTransient) {
          this.emit(
            sessionId,
            event.eventId,
            event.event,
            event.bindingGeneration,
            event.execTurnId,
          );
          return true;
        }
        return this.options.transport.trySendTransient(sessionId, prepared.createLine);
      },
    };
  }

  private async emitWithExpectedClass(
    sessionId: string | null,
    adapterEvent: EventInput,
    expected: 'durable' | 'coalesced',
  ): Promise<void> {
    const actual = deliveryClassForEvent(adapterEvent.event);
    if (actual !== expected) {
      throw new AdapterError('invalid_request', 'The coding agent emitted an invalid event class.');
    }
    const prepared = this.prepareEvent(sessionId, adapterEvent, true);
    if (!prepared) return;
    if (!this.options.transport.sendEvent) {
      this.emit(
        sessionId,
        adapterEvent.eventId,
        adapterEvent.event,
        adapterEvent.bindingGeneration,
        adapterEvent.execTurnId,
      );
      return;
    }
    await this.options.transport.sendEvent(
      expected,
      sessionId,
      expected === 'coalesced' ? coalescedKeyForEvent(adapterEvent.event) : null,
      prepared.createLine,
    );
    this.settleEventTurn(prepared.bound, adapterEvent.event);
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
    const bound = sessionId === null ? undefined : this.sessions.get(sessionId);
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
        throw new AdapterError('unknown_session', 'This coding conversation was reconnected.', true);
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
      bound.commands = adapterEvent.event.commands;
    }
    const execTurnId = bound && eventOwnsTurn(adapterEvent.event)
      ? this.resolveEventTurnId(bound, adapterEvent)
      : undefined;
    const deliveryClass = deliveryClassForEvent(adapterEvent.event);
    const createFrame = (sequence: number) => harnessHost.event(
      adapterEvent.eventId,
      sessionId,
      sequence,
      this.now(),
      adapterEvent.event,
      execTurnId,
      eventGeneration,
    );
    const createLine = (sequence: number) => {
      const frame = createFrame(sequence);
      if (bound) this.recordRate(bound, deliveryClass, adapterEvent.event, frame);
      return encodeFrame(frame);
    };
    return { bound, deliveryClass, createFrame, createLine };
  }

  private settleEventTurn(bound: BoundSession | undefined, event: HarnessEvent): void {
    if (bound?.activeTurn && event.kind === 'turn' && event.status !== 'started') {
      bound.activeTurn.terminalObserved = true;
      bound.activeTurn = null;
    }
  }

  private resolveEventTurnId(bound: BoundSession, event: EventInput): string | undefined {
    const hostTurnId = bound.activeTurn?.execTurnId ?? bound.reconcileTurnId ?? undefined;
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
    const bound = [...this.sessions.values()];
    this.sessions.clear();
    this.sequences.clear();
    for (const entry of bound) this.options.transport.forgetSession?.(entry.session.sessionId);
    await Promise.all(
      bound.map(async (entry) => {
        try {
          await entry.adapter.close(entry.session);
        } catch (error) {
          this.diagnose(
            `close failed for ${entry.adapter.harnessId}: ${describeError(error)}`,
          );
        }
      }),
    );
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
    if (!bound) {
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
      return `session:${request.sessionId}`;
    case 'inventory.refresh':
    case 'session.interrupt':
    case 'session.close':
    case 'configuration.probe':
      return null;
  }
}

function eventOwnsTurn(event: HarnessEvent): boolean {
  return event.kind !== 'commands_changed'
    && event.kind !== 'models_changed'
    && event.kind !== 'inventory_changed';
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
