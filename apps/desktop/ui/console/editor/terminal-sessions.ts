/**
 * Terminal session ownership and native lifecycle serialization.
 *
 * Identity is deliberately a nested map rather than a concatenated string.
 * A terminal slot can only be found through its owning thread, while the PTY
 * wire id is an opaque token minted for each native start generation.
 */

export type SessionState = 'idle' | 'starting' | 'live' | 'closing' | 'closed';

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
  wireId: string | null;
  generation: number;
  refs: number;
  startRequested: boolean;
  state: SessionState;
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

  constructor(
    private readonly runtime: TerminalRuntime,
    private readonly mintWireId: () => string,
    private readonly reportFault: (error: unknown) => void = () => undefined,
    private readonly onSessionDropped: (threadId: string, slotId: string) => void = () => undefined,
  ) {}

  get staleCallbackCount(): number {
    return this._staleCallbackCount;
  }

  retain(threadId: string, slotId: string, cwd: string): TerminalSessionSnapshot {
    const session = this.getOrCreate(threadId, slotId, cwd);
    session.refs += 1;
    return this.copy(session);
  }

  release(threadId: string, slotId: string): void {
    const session = this.get(threadId, slotId);
    if (!session) return;
    session.refs = Math.max(0, session.refs - 1);
    queueMicrotask(() => { void this.reconcile(session); });
  }

  reveal(threadId: string, slotId: string, cwd: string): Promise<void> {
    const session = this.getOrCreate(threadId, slotId, cwd);
    session.startRequested = true;
    return this.reconcile(session);
  }

  setDataHandler(threadId: string, slotId: string, cwd: string, handler: (data: Uint8Array) => void): void {
    this.getOrCreate(threadId, slotId, cwd).onData = handler;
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

  private getOrCreate(threadId: string, slotId: string, cwd: string): ManagedTerminalSession {
    const existing = this.get(threadId, slotId);
    if (existing) {
      if (existing.cwd !== cwd) throw new Error('A terminal session cannot change folders.');
      return existing;
    }

    const slots = this.sessions.get(threadId) ?? new Map<string, ManagedTerminalSession>();
    this.sessions.set(threadId, slots);
    const session: ManagedTerminalSession = {
      threadId,
      slotId,
      cwd,
      wireId: null,
      generation: 0,
      refs: 0,
      startRequested: false,
      state: 'idle',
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
        session.state = 'idle';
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
    session.state = 'starting';
    try {
      await this.runtime.start({
        threadId: session.threadId,
        slotId: session.slotId,
        cwd: session.cwd,
        generation,
        wireId,
        onData: (data) => {
          if (!this.isCurrent(session, generation, wireId)) {
            this._staleCallbackCount += 1;
            return;
          }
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
          session.state = 'closed';
          session.wireId = null;
          void this.reconcile(session);
        },
      });
      if (this.isCurrent(session, generation, wireId)) session.state = 'live';
    } catch (error) {
      if (this.isCurrent(session, generation, wireId)) {
        session.state = 'closed';
        session.wireId = null;
        session.startRequested = false;
      }
      this.reportFault(error);
    }
  }

  private async close(session: ManagedTerminalSession): Promise<void> {
    const wireId = session.wireId;
    session.state = 'closing';
    if (wireId) {
      try {
        await this.runtime.close(wireId);
      } catch (error) {
        this.reportFault(error);
      }
    }
    session.state = 'closed';
    session.wireId = null;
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
  }

  private copy(session: ManagedTerminalSession): TerminalSessionSnapshot {
    const { threadId, slotId, cwd, wireId, generation, refs, startRequested, state } = session;
    return { threadId, slotId, cwd, wireId, generation, refs, startRequested, state };
  }
}
