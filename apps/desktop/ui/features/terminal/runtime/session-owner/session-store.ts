import {
  SHELL_LAUNCH,
  sameTerminalLaunch,
  type SessionState,
  type TerminalLaunch,
  type TerminalSessionSnapshot,
} from './contracts.js';

export interface ManagedTerminalSession extends TerminalSessionSnapshot {
  /** Another window is taking this process over, so releasing the view must not end it. */
  keepProcess: boolean;
  op: Promise<void>;
  onData: (data: Uint8Array) => void;
}

/** Mutable session records and change notification, isolated from lifecycle IO. */
export class TerminalSessionStore {
  private readonly sessions = new Map<string, Map<string, ManagedTerminalSession>>();
  private readonly listeners = new Set<() => void>();
  private staleCallbacks = 0;

  constructor(
    private readonly reportFault: (error: unknown) => void,
    private readonly onSessionDropped: (threadId: string, slotId: string) => void,
  ) {}

  get staleCallbackCount(): number {
    return this.staleCallbacks;
  }

  noteStaleCallback(): void {
    this.staleCallbacks += 1;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  transition(session: ManagedTerminalSession, state: SessionState): void {
    if (session.state === state) return;
    session.state = state;
    this.notify();
  }

  /**
   * Record terminal output without making every streamed chunk a React update.
   * The first byte is a lifecycle fact because it decides whether a settled
   * worker should show its transcript or its recovery card.
   */
  recordOutput(session: ManagedTerminalSession, bytes: number, at: number): void {
    if (bytes <= 0) return;
    const wasEmpty = session.outputBytes === 0;
    session.outputBytes += bytes;
    session.lastOutputAt = at;
    if (wasEmpty) this.notify();
  }

  outputProgress(threadId: string, slotId: string): { bytes: number; at: number } | null {
    const session = this.get(threadId, slotId);
    return session ? { bytes: session.outputBytes, at: session.lastOutputAt } : null;
  }

  get(threadId: string, slotId: string): ManagedTerminalSession | undefined {
    return this.sessions.get(threadId)?.get(slotId);
  }

  threadSessions(threadId: string): ManagedTerminalSession[] {
    return [...(this.sessions.get(threadId)?.values() ?? [])];
  }

  getOrCreate(
    threadId: string,
    slotId: string,
    cwd: string,
    launch: TerminalLaunch = SHELL_LAUNCH,
  ): ManagedTerminalSession {
    const existing = this.get(threadId, slotId);
    if (existing) {
      if (existing.cwd !== cwd) throw new Error('A terminal session cannot change folders.');
      if (!sameTerminalLaunch(existing.launch, launch)) {
        if (existing.launch.kind === 'worker' && launch.kind === 'worker') {
          existing.launch = launch;
          this.notify();
        } else {
          this.reportFault(new Error('Ignored a stale terminal launch for an existing session.'));
        }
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
      keepProcess: false,
      op: Promise.resolve(),
      onData: () => undefined,
    };
    slots.set(slotId, session);
    return session;
  }

  dropIfUnused(session: ManagedTerminalSession): void {
    if (session.refs !== 0 || (session.state !== 'idle' && session.state !== 'closed')) return;
    const slots = this.sessions.get(session.threadId);
    if (!slots || slots.get(session.slotId) !== session) return;
    slots.delete(session.slotId);
    if (slots.size === 0) this.sessions.delete(session.threadId);
    this.onSessionDropped(session.threadId, session.slotId);
    this.notify();
  }

  snapshot(threadId: string, slotId: string): TerminalSessionSnapshot | null {
    const session = this.get(threadId, slotId);
    return session ? this.copy(session) : null;
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // Observers cannot derail process lifecycle transitions.
      }
    }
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
