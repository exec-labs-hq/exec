import {
  SHELL_LAUNCH,
  type TerminalLaunch,
  type TerminalRuntime,
  type TerminalSessionSnapshot,
} from './contracts.js';
import { TerminalSessionReconciler } from './session-reconciler.js';
import { TerminalSessionStore } from './session-store.js';

/** One serialized terminal-session owner per renderer. */
export class TerminalSessionOwner {
  private readonly store: TerminalSessionStore;
  private readonly reconciler: TerminalSessionReconciler;

  constructor(
    runtime: TerminalRuntime,
    mintWireId: () => string,
    reportFault: (error: unknown) => void = () => undefined,
    onSessionDropped: (threadId: string, slotId: string) => void = () => undefined,
  ) {
    this.store = new TerminalSessionStore(reportFault, onSessionDropped);
    this.reconciler = new TerminalSessionReconciler(this.store, runtime, mintWireId, reportFault);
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

  restart(threadId: string, slotId: string): Promise<void> {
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
    const slots = this.store.threadSessions(threadId);
    if (slots.length === 0) return;
    for (const session of slots) {
      session.refs = 0;
      session.startRequested = false;
    }
    await Promise.all(slots.map((session) => this.reconciler.reconcile(session)));
  }
}
