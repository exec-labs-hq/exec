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
  HarnessEvent,
  HarnessFailure,
  HarnessHostToHost,
  HarnessInventoryItem,
  HarnessRequest,
  HarnessResponse,
  HostToHarnessHost,
} from './protocol.js';
import type { AdapterSession, HarnessAdapter } from './adapter.js';
import { AdapterError } from './adapter.js';
import {
  HARNESS_PROTOCOL_VERSION,
  decodeHostFrame,
  describeFrameError,
  harnessHost,
} from './codec.js';

/** Where the host writes frames and diagnostics. Injected for tests. */
export interface HostTransport {
  /** Write one protocol frame. The caller adds no newline. */
  send(frame: HarnessHostToHost): void;
  /** Diagnostics. Never protocol; never user text or secrets. */
  log(message: string): void;
}

interface BoundSession {
  readonly adapter: HarnessAdapter;
  readonly session: AdapterSession;
  readonly threadId: string;
  commands: HarnessCommand[];
}

export interface HarnessHostOptions {
  readonly hostVersion: string;
  readonly adapters: readonly HarnessAdapter[];
  readonly transport: HostTransport;
  /** Injected for deterministic event timestamps in tests. */
  readonly now?: () => number;
}

export class HarnessHost {
  private readonly adapters = new Map<string, HarnessAdapter>();
  private readonly sessions = new Map<string, BoundSession>();
  /** Next sequence per scope. `null` key is the host scope. */
  private readonly sequences = new Map<string | null, number>();
  private readonly handledRequestIds = new Set<string>();
  /** Per-session and per-adapter chains prevent conflicting lifecycle calls
   * without letting one wedged vendor process block every conversation. */
  private readonly requestChains = new Map<string, Promise<void>>();
  private shuttingDown = false;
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
        this.handleHello(frame.v);
        return;
      case 'shutdown':
        await this.shutdown();
        return;
      case 'request':
        await this.scheduleRequest(frame.id, frame.payload);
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

  private handleHello(hostProtocolVersion: number): void {
    if (hostProtocolVersion !== HARNESS_PROTOCOL_VERSION) {
      // A version mismatch is not recoverable by retrying: the two sides would
      // disagree about the meaning of every later frame.
      this.options.transport.send(
        harnessHost.fatal(
          'Exec and its coding agent host are different versions. Restart Exec to continue.',
        ),
      );
      return;
    }
    this.options.transport.send(
      harnessHost.ready(HARNESS_PROTOCOL_VERSION, this.options.hostVersion, this.packIds),
    );
  }

  /**
   * Answer one request exactly once.
   *
   * Duplicate ids are dropped rather than answered twice, because the host
   * correlates on id and a second response would settle an unrelated later call.
   */
  private async handleRequest(id: string, request: HarnessRequest): Promise<void> {
    if (this.handledRequestIds.has(id)) {
      this.diagnose(`dropped duplicate request id ${id}`);
      return;
    }
    this.handledRequestIds.add(id);

    if (this.shuttingDown) {
      this.fail(id, {
        code: 'internal_error',
        message: 'Exec is shutting down.',
        retryable: true,
      });
      return;
    }

    try {
      const payload = await this.dispatch(request);
      this.options.transport.send(harnessHost.ok(id, payload));
    } catch (error) {
      this.fail(id, toFailure(error));
    }
  }

  private async dispatch(request: HarnessRequest): Promise<HarnessResponse> {
    switch (request.op) {
      case 'inventory.refresh':
        return { op: 'inventory.refresh', items: await this.detect(request.harnessId) };

      case 'session.create': {
        const adapter = this.requireAdapter(request.harnessId);
        const ready = await adapter.create({
          sessionId: request.sessionId,
          threadId: request.threadId,
          worktreePath: request.worktreePath,
          modelId: request.modelId,
        });
        return this.bind(adapter, request.threadId, ready);
      }

      case 'session.resume': {
        const adapter = this.requireAdapter(request.harnessId);
        const ready = await adapter.resume({
          sessionId: request.sessionId,
          threadId: request.threadId,
          worktreePath: request.worktreePath,
          nativeSessionId: request.nativeSessionId,
          modelId: request.modelId,
        });
        return this.bind(adapter, request.threadId, ready);
      }

      case 'session.send': {
        const bound = this.requireSession(request.sessionId);
        // The exact text, byte for byte. This is the one line of code that the
        // whole "Exec is not a coding agent" decision rests on.
        await bound.adapter.send(bound.session, request.text);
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
        await bound.adapter.invokeCommand(bound.session, command, request.argumentText);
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

      case 'session.close': {
        // Closing an unknown session is a success, not a failure: after a restart
        // the host may legitimately close something this process never opened.
        const bound = this.sessions.get(request.sessionId);
        if (bound) {
          this.sessions.delete(request.sessionId);
          this.sequences.delete(request.sessionId);
          await bound.adapter.close(bound.session);
        }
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
          return await adapter.detect({});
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
    threadId: string,
    ready: Awaited<ReturnType<HarnessAdapter['create']>>,
  ): HarnessResponse {
    this.sessions.set(ready.session.sessionId, {
      adapter,
      session: ready.session,
      threadId,
      commands: ready.commands,
    });
    adapter.bound?.(ready.session);
    return {
      op: 'session.ready',
      binding: {
        sessionId: ready.session.sessionId,
        threadId,
        harnessId: adapter.harnessId,
        nativeSessionId: ready.session.nativeSessionId,
        modelId: ready.session.modelId,
        worktreePath: ready.session.worktreePath,
        adapterVersion: adapter.adapterVersion,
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
  emit(sessionId: string | null, eventId: string, event: HarnessEvent): void {
    if (sessionId !== null && !this.sessions.has(sessionId)) {
      // A stale event from a closed session must not reach the renderer, and must
      // not consume a sequence number the next session would need.
      this.diagnose(`dropped event for unknown session ${sessionId}`);
      return;
    }
    if (event.kind === 'commands_changed' && sessionId !== null) {
      const bound = this.sessions.get(sessionId);
      if (bound) bound.commands = event.commands;
    }
    const scope = sessionId;
    const sequence = (this.sequences.get(scope) ?? 0) + 1;
    this.sequences.set(scope, sequence);
    this.options.transport.send(
      harnessHost.event(eventId, sessionId, sequence, this.now(), event),
    );
  }

  /** Sink an adapter can hold without reaching into the host. */
  eventSink(): (sessionId: string | null, event: { eventId: string; event: HarnessEvent }) => void {
    return (sessionId, { eventId, event }) => this.emit(sessionId, eventId, event);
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

  private fail(id: string, error: HarnessFailure): void {
    this.options.transport.send(harnessHost.failed(id, error));
  }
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
      return `adapter:${request.harnessId}`;
    case 'session.send':
    case 'session.invoke_command':
    case 'session.respond':
      return `session:${request.sessionId}`;
    case 'inventory.refresh':
    case 'session.interrupt':
    case 'session.close':
    case 'configuration.probe':
      return null;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    },
    configuration: [],
    adapterVersion: adapter.adapterVersion,
    models: [],
  };
}
