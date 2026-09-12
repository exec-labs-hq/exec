/**
 * Terminal session ownership and native lifecycle serialization.
 *
 * Identity is deliberately a nested map rather than a concatenated string.
 * A terminal slot can only be found through its owning thread, while the PTY
 * wire id is an opaque token minted for each native start generation.
 */

export type SessionState = 'idle' | 'starting' | 'live' | 'closing' | 'closed';

/**
 * What a terminal session starts.
 *
 * Defined here, in the lifecycle owner, rather than in the tab model, because
 * the owner is what has to keep it immutable for the life of a session. The tab
 * model imports this type; the dependency deliberately points that way.
 *
 * For an agent the renderer carries an opaque id and nothing else. It never
 * holds a program, an argument vector, or a working directory for an agent
 * launch, so there is no renderer state that could be tampered with into a
 * different command.
 */
export type TerminalLaunch =
  | { kind: 'shell' }
  | {
    kind: 'agent';
    agentId: string;
    agentName: string;
    icon: string;
    /**
     * A first message this agent is started with, where its vendor documents
     * an interactive prompt form.
     *
     * It belongs to the first spawn and nothing else: it is not part of the
     * session's identity, and it is dropped once the program has it, so a
     * restart never re-asks a question that was already answered.
     */
    prompt?: string;
  }
  /**
   * Reopen a previously discovered session of a Terminal agent.
   *
   * The ticket is even less than an agent id: native code minted it after it
   * had already resolved the row, revalidated its file, and resolved a program,
   * so this carries no decision at all - only the right to start what native
   * code already decided.
   */
  | { kind: 'agent-session'; ticketId: string; agentName: string; icon: string };

const SHELL_LAUNCH: TerminalLaunch = { kind: 'shell' };

function sameLaunch(left: TerminalLaunch, right: TerminalLaunch): boolean {
  if (left.kind !== right.kind) return false;
  // Compared by agent, deliberately not by prompt: one slot runs one program,
  // and a second message to a running agent is a message, not a different
  // launch.
  if (left.kind === 'agent' && right.kind === 'agent') return left.agentId === right.agentId;
  if (left.kind === 'agent-session' && right.kind === 'agent-session') {
    return left.ticketId === right.ticketId;
  }
  return true;
}

export interface TerminalSlot {
  id: string;
  title: number;
  cwd: string;
}

/**
 * Terminal pane creation has no product-level limit.
 * Keeping this small policy beside the lifecycle owner lets the UI and its
 * regression test share one source of truth without importing xterm.
 */
export function appendTerminalSlot(slots: readonly TerminalSlot[], id: string, cwd: string): TerminalSlot[] {
  return [...slots, { id, title: (slots.at(-1)?.title ?? 0) + 1, cwd }];
}

export interface TerminalStartCall {
  threadId: string;
  slotId: string;
  cwd: string;
  /**
   * Resolved once per start generation and owned by that generation.
   *
   * Editing or disabling an agent afterwards affects the next launch only, so a
   * running terminal can always be explained by what was true when it started.
   */
  launch: TerminalLaunch;
  wireId: string;
  generation: number;
  onData: (data: Uint8Array) => void;
  onExit: () => void;
}

export interface TerminalRuntime {
  start(call: TerminalStartCall): Promise<void>;
  close(wireId: string): Promise<void>;
}

export interface TerminalSessionSnapshot {
  threadId: string;
  slotId: string;
  cwd: string;
  launch: TerminalLaunch;
  wireId: string | null;
  generation: number;
  refs: number;
  startRequested: boolean;
  state: SessionState;
  /**
   * Why the last start failed, as a native reason code, or `null`.
   *
   * Cleared when a new start is attempted so a retry does not show the previous
   * failure while it is in flight.
   */
  lastFailure: string | null;
  /**
   * Bytes this generation has produced, and when the last of them arrived.
   *
   * Kept because "the process started" and "the program can take input" are
   * different facts. A full-screen agent paints a banner and an input box
   * before it reads a keystroke, and anything typed into it before then is
   * dropped. Output that has arrived and then gone quiet is the only evidence
   * available that it is ready, so a prompt delivered from outside the terminal
   * waits for it.
   *
   * Reset per start generation: a restarted agent has to paint again.
   */
  outputBytes: number;
  lastOutputAt: number;
}

interface ManagedTerminalSession extends TerminalSessionSnapshot {
  op: Promise<void>;
  onData: (data: Uint8Array) => void;
}

/**
 * One owner per renderer. All transitions are serialized through `op`, and
 * desired state is represented independently by `refs` and `startRequested`.
 * This lets a retain/reveal arriving during a close deterministically start the
 * next generation only after the old native PTY has closed.
 */
export class TerminalSessionOwner {
  private readonly sessions = new Map<string, Map<string, ManagedTerminalSession>>();
  private _staleCallbackCount = 0;
  /**
   * Observers of lifecycle transitions.
   *
   * Deliberately the narrowest possible surface: a bare "something changed"
   * signal with no payload and no per-session filtering. A reader calls
   * `snapshot` for the value it wants. That keeps this out of the serialized
   * state machine entirely, where anything richer would risk becoming a second
   * source of truth about a session's state.
   *
   * It replaces a one-second poll in the view layer, which delayed the stopped
   * state by up to a second and made a keyboard-accessibility affordance depend
   * on a timer.
   */
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly runtime: TerminalRuntime,
    private readonly mintWireId: () => string,
    private readonly reportFault: (error: unknown) => void = () => undefined,
    private readonly onSessionDropped: (threadId: string, slotId: string) => void = () => undefined,
  ) {}

  get staleCallbackCount(): number {
    return this._staleCallbackCount;
  }

  /** Observe lifecycle transitions. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Move a session to a new state and tell observers.
   *
   * Every state assignment goes through here so a transition cannot be made
   * without being announced. Listeners are invoked after the assignment, so an
   * observer that immediately reads `snapshot` sees the new value.
   */
  private transition(session: ManagedTerminalSession, state: SessionState): void {
    if (session.state === state) return;
    session.state = state;
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // An observer that throws must not derail a lifecycle transition. It is
        // watching a process; it does not get to influence one.
      }
    }
  }

  /**
   * Observe one session's output progress without joining the render path.
   *
   * A reader that has to know when a program is ready to be typed into gets it
   * from here, together with `subscribe`. Deliberately not part of the React
   * snapshot comparison: output moves constantly, and the views only repaint on
   * lifecycle transitions.
   */
  outputProgress(threadId: string, slotId: string): { bytes: number; at: number } | null {
    const session = this.get(threadId, slotId);
    return session ? { bytes: session.outputBytes, at: session.lastOutputAt } : null;
  }

  retain(
    threadId: string,
    slotId: string,
    cwd: string,
    launch: TerminalLaunch = SHELL_LAUNCH,
  ): TerminalSessionSnapshot {
    const session = this.getOrCreate(threadId, slotId, cwd, launch);
    session.refs += 1;
    return this.copy(session);
  }

  release(threadId: string, slotId: string): void {
    const session = this.get(threadId, slotId);
    if (!session) return;
    session.refs = Math.max(0, session.refs - 1);
    queueMicrotask(() => { void this.reconcile(session); });
  }

  reveal(
    threadId: string,
    slotId: string,
    cwd: string,
    launch: TerminalLaunch = SHELL_LAUNCH,
  ): Promise<void> {
    const session = this.getOrCreate(threadId, slotId, cwd, launch);
    session.startRequested = true;
    return this.reconcile(session);
  }

  /**
   * Start a fresh generation after a session has stopped.
   *
   * Explicit, and only from a stopped state. A terminal agent that exits must
   * never come back on its own: the person asked for a process, watched it end,
   * and gets to decide whether to run it again.
   */
  restart(threadId: string, slotId: string): Promise<void> {
    const session = this.get(threadId, slotId);
    if (!session || session.state !== 'closed') return Promise.resolve();
    session.lastFailure = null;
    session.startRequested = true;
    this.transition(session, 'idle');
    return this.reconcile(session);
  }

  setDataHandler(
    threadId: string,
    slotId: string,
    cwd: string,
    handler: (data: Uint8Array) => void,
    launch: TerminalLaunch = SHELL_LAUNCH,
  ): void {
    this.getOrCreate(threadId, slotId, cwd, launch).onData = handler;
  }

  snapshot(threadId: string, slotId: string): TerminalSessionSnapshot | null {
    const session = this.get(threadId, slotId);
    return session ? this.copy(session) : null;
  }

  async whenSettled(threadId: string, slotId: string): Promise<void> {
    while (true) {
      const session = this.get(threadId, slotId);
      if (!session) return;
      const op = session.op;
      await op;
      if (this.get(threadId, slotId)?.op === op) return;
    }
  }

  async closeThread(threadId: string): Promise<void> {
    const slots = this.sessions.get(threadId);
    if (!slots) return;
    const sessions = [...slots.values()];
    for (const session of sessions) {
      session.refs = 0;
      session.startRequested = false;
    }
    await Promise.all(sessions.map((session) => this.reconcile(session)));
  }

  private get(threadId: string, slotId: string): ManagedTerminalSession | undefined {
    return this.sessions.get(threadId)?.get(slotId);
  }

  private getOrCreate(
    threadId: string,
    slotId: string,
    cwd: string,
    launch: TerminalLaunch,
  ): ManagedTerminalSession {
    const existing = this.get(threadId, slotId);
    if (existing) {
      if (existing.cwd !== cwd) throw new Error('A terminal session cannot change folders.');
      // One slot, one thing being run. A slot's launch is fixed for its life, so
      // a mismatch means the caller is working from a stale render.
      //
      // Ignore it rather than throw. This is reached from a React effect, and a
      // stale prop during a transition is an ordinary occurrence, not a
      // programming error worth turning into a centre-pane crash. The existing
      // session is authoritative and returning it is both safe and correct: the
      // immutable launch snapshot is exactly what keeps the running process
      // explainable.
      if (!sameLaunch(existing.launch, launch)) {
        this.reportFault(
          new Error('Ignored a stale terminal launch for an existing session.'),
        );
      }
      return existing;
    }

    const slots = this.sessions.get(threadId) ?? new Map<string, ManagedTerminalSession>();
    this.sessions.set(threadId, slots);
    const session: ManagedTerminalSession = {
      threadId,
      slotId,
      cwd,
      launch,
      wireId: null,
      generation: 0,
      refs: 0,
      startRequested: false,
      state: 'idle',
      lastFailure: null,
      outputBytes: 0,
      lastOutputAt: 0,
      op: Promise.resolve(),
      onData: () => undefined,
    };
    slots.set(slotId, session);
    return session;
  }

  private reconcile(session: ManagedTerminalSession): Promise<void> {
    const next = session.op.then(() => this.reconcileNow(session));
    session.op = next.catch((error: unknown) => {
      this.reportFault(error);
    });
    return session.op;
  }

  private async reconcileNow(session: ManagedTerminalSession): Promise<void> {
    while (true) {
      if (session.state === 'idle') {
        if (session.refs === 0) {
          this.dropIfUnused(session);
          return;
        }
        if (!session.startRequested) return;
        await this.start(session);
        continue;
      }

      if (session.state === 'live') {
        if (session.refs !== 0) return;
        await this.close(session);
        continue;
      }

      if (session.state === 'closed') {
        if (session.refs === 0) {
          this.dropIfUnused(session);
          return;
        }
        if (!session.startRequested) return;
        this.transition(session, 'idle');
        continue;
      }

      // `starting` and `closing` exist only while this serialized operation is
      // awaiting native work. A queued reconcile runs immediately afterward.
      return;
    }
  }

  private async start(session: ManagedTerminalSession): Promise<void> {
    const generation = ++session.generation;
    const wireId = this.mintWireId();
    session.wireId = wireId;
    session.lastFailure = null;
    session.outputBytes = 0;
    session.lastOutputAt = 0;
    this.transition(session, 'starting');
    try {
      await this.runtime.start({
        threadId: session.threadId,
        slotId: session.slotId,
        cwd: session.cwd,
        launch: session.launch,
        generation,
        wireId,
        onData: (data) => {
          if (!this.isCurrent(session, generation, wireId)) {
            this._staleCallbackCount += 1;
            return;
          }
          session.outputBytes += data.length;
          session.lastOutputAt = Date.now();
          session.onData(data);
        },
        onExit: () => {
          if (!this.isCurrent(session, generation, wireId)) {
            this._staleCallbackCount += 1;
            return;
          }
          // `pty_close` emits this event before its Promise resolves. During a
          // deliberate close, desired state may already have gained new refs,
          // so this notification must never overwrite them. The queued close
          // completion re-evaluates the desired state and starts a new wire id
          // if the slot was revealed again.
          if (session.state === 'closing') return;
          session.wireId = null;
          this.transition(session, 'closed');
          void this.reconcile(session);
        },
      });
      if (this.isCurrent(session, generation, wireId)) {
        // The program now holds the initial prompt, so the launch stops
        // carrying it. A restart of this slot starts the agent, not the
        // conversation it had the first time.
        if (session.launch.kind === 'agent' && session.launch.prompt !== undefined) {
          session.launch = { ...session.launch, prompt: undefined };
        }
        this.transition(session, 'live');
      }
    } catch (error) {
      if (this.isCurrent(session, generation, wireId)) {
        session.wireId = null;
        session.startRequested = false;
        session.lastFailure = failureReason(error);
        this.transition(session, 'closed');
      }
      this.reportFault(error);
    }
  }

  private async close(session: ManagedTerminalSession): Promise<void> {
    const wireId = session.wireId;
    this.transition(session, 'closing');
    if (wireId) {
      try {
        await this.runtime.close(wireId);
      } catch (error) {
        this.reportFault(error);
      }
    }
    session.wireId = null;
    this.transition(session, 'closed');
  }

  private isCurrent(session: ManagedTerminalSession, generation: number, wireId: string): boolean {
    return session.generation === generation && session.wireId === wireId && session.state !== 'closed';
  }

  private dropIfUnused(session: ManagedTerminalSession): void {
    if (session.refs !== 0 || session.state !== 'idle' && session.state !== 'closed') return;
    const slots = this.sessions.get(session.threadId);
    if (!slots || slots.get(session.slotId) !== session) return;
    slots.delete(session.slotId);
    if (slots.size === 0) this.sessions.delete(session.threadId);
    this.onSessionDropped(session.threadId, session.slotId);
    this.notify();
  }

  private copy(session: ManagedTerminalSession): TerminalSessionSnapshot {
    const {
      threadId, slotId, cwd, launch, wireId, generation, refs, startRequested, state, lastFailure,
      outputBytes, lastOutputAt,
    } = session;
    return {
      threadId, slotId, cwd, launch, wireId, generation, refs, startRequested, state, lastFailure,
      outputBytes, lastOutputAt,
    };
  }
}

/**
 * Pull the native reason code out of a rejected start.
 *
 * Native puts it in `code`, namespaced, because `code` already is the stable
 * machine-readable name for what kind of failure this is. Only the renderer
 * knows the agent's display name, so only the renderer can turn it into copy;
 * see `agent-readiness.ts`. Anything unrecognisable becomes `internal`, so the
 * caller always has something it can map.
 */
export const TERMINAL_AGENT_ERROR_PREFIX = 'terminal_agent.';

function failureReason(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.startsWith(TERMINAL_AGENT_ERROR_PREFIX)) {
      return code.slice(TERMINAL_AGENT_ERROR_PREFIX.length);
    }
  }
  return 'internal';
}
