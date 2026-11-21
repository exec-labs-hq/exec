import {
  SHELL_LAUNCH,
  type TerminalAdoption,
  type TerminalLaunch,
  type TerminalRuntime,
  type TerminalSessionSnapshot,
} from './contracts.js';
import { TerminalSessionReconciler } from './session-reconciler.js';
import { TerminalSessionStore } from './session-store.js';

const adoptionKey = (threadId: string, slotId: string): string => `${threadId}\u0000${slotId}`;

/** One serialized terminal-session owner per renderer. */
export class TerminalSessionOwner {
  private readonly store: TerminalSessionStore;
  private readonly reconciler: TerminalSessionReconciler;
  private readonly suspendedThreads = new Map<string, number>();
  /** Running processes whose next start for a slot attaches instead of creating. */
  private readonly adoptions = new Map<string, TerminalAdoption>();

  constructor(
    runtime: TerminalRuntime,
    mintWireId: () => string,
    reportFault: (error: unknown) => void = () => undefined,
    onSessionDropped: (threadId: string, slotId: string) => void = () => undefined,
  ) {
    this.store = new TerminalSessionStore(reportFault, onSessionDropped);
    this.reconciler = new TerminalSessionReconciler(this.store, runtime, mintWireId, reportFault,
      (threadId) => this.suspendedThreads.has(threadId), (threadId, slotId) => this.takeAdoption(threadId, slotId));
  }

  get staleCallbackCount(): number {
    return this.store.staleCallbackCount;
  }

  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener);
  }

  outputProgress(threadId: string, slotId: string): { bytes: number; at: number } | null {
    return this.store.outputProgress(threadId, slotId);
  }

  retain(threadId: string, slotId: string, cwd: string, launch: TerminalLaunch = SHELL_LAUNCH): TerminalSessionSnapshot {
    const session = this.store.getOrCreate(threadId, slotId, cwd, launch);
    session.refs += 1;
    return this.store.snapshot(threadId, slotId)!;
  }

  release(threadId: string, slotId: string): void {
    const session = this.store.get(threadId, slotId);
    if (!session) return;
    session.refs = Math.max(0, session.refs - 1);
    queueMicrotask(() => { void this.reconciler.reconcile(session); });
  }

  reveal(threadId: string, slotId: string, cwd: string, launch: TerminalLaunch = SHELL_LAUNCH): Promise<void> {
    if (this.suspendedThreads.has(threadId)) return Promise.resolve();
    const session = this.store.getOrCreate(threadId, slotId, cwd, launch);
    // Returning to an ended agent is a view action. Only explicit Restart may
    // replace its process; opening the view must not silently lose its history.
    if (session.state === 'closed'
      && (session.launch.kind === 'agent' || session.launch.kind === 'agent-session')) {
      return Promise.resolve();
    }
    session.startRequested = true;
    return this.reconciler.reconcile(session);
  }

  /** The next start of this slot joins the running process rather than creating one. */
  adopt(threadId: string, slotId: string, adoption: TerminalAdoption): void {
    this.adoptions.set(adoptionKey(threadId, slotId), adoption);
  }

  /** Releasing this slot's last view leaves its process running, for a window that takes it over. */
  keepProcessOnRelease(threadId: string, slotId: string): void {
    const session = this.store.get(threadId, slotId);
    if (session) session.keepProcess = true;
  }

  private takeAdoption(threadId: string, slotId: string): TerminalAdoption | undefined {
    const key = adoptionKey(threadId, slotId);
    const adoption = this.adoptions.get(key);
    this.adoptions.delete(key);
    return adoption;
  }

  restart(threadId: string, slotId: string): Promise<void> {
    if (this.suspendedThreads.has(threadId)) return Promise.resolve();
    const session = this.store.get(threadId, slotId);
    if (!session || session.state !== 'closed') return Promise.resolve();
    session.lastFailure = null;
    session.startRequested = true;
    this.store.transition(session, 'idle');
    return this.reconciler.reconcile(session);
  }

  setDataHandler(threadId: string, slotId: string, cwd: string, handler: (data: Uint8Array) => void, launch: TerminalLaunch = SHELL_LAUNCH): void {
    this.store.getOrCreate(threadId, slotId, cwd, launch).onData = handler;
  }

  snapshot(threadId: string, slotId: string): TerminalSessionSnapshot | null {
    return this.store.snapshot(threadId, slotId);
  }

  async whenSettled(threadId: string, slotId: string): Promise<void> {
    while (true) {
      const session = this.store.get(threadId, slotId);
      if (!session) return;
      const op = session.op;
      await op;
      if (this.store.get(threadId, slotId)?.op === op) return;
    }
  }

  async closeThread(threadId: string): Promise<void> {
    for (const key of this.adoptions.keys()) {
      if (key.startsWith(`${threadId}\u0000`)) this.adoptions.delete(key);
    }
    const slots = this.store.threadSessions(threadId);
    if (slots.length === 0) return;
    for (const session of slots) {
      if (!this.suspendedThreads.has(threadId)) session.refs = 0;
      session.startRequested = false;
    }
    await Promise.all(slots.map((session) => this.reconciler.reconcile(session)));
  }

  /** Fence process admission while a worktree is being removed. */
  suspendThread(threadId: string): () => void {
    this.suspendedThreads.set(threadId, (this.suspendedThreads.get(threadId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (this.suspendedThreads.get(threadId) ?? 1) - 1;
      if (remaining > 0) this.suspendedThreads.set(threadId, remaining);
      else {
        this.suspendedThreads.delete(threadId);
        for (const session of this.store.threadSessions(threadId)) void this.reconciler.reconcile(session);
      }
    };
  }
}
