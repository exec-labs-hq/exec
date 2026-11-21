import { terminalFailureReason } from './failure.js';
import type { ManagedTerminalSession, TerminalSessionStore } from './session-store.js';
import type { TerminalAdoption, TerminalRuntime } from './contracts.js';

/** Serializes desired terminal state with native start and close operations. */
export class TerminalSessionReconciler {
  constructor(
    private readonly store: TerminalSessionStore,
    private readonly runtime: TerminalRuntime,
    private readonly mintWireId: () => string,
    private readonly reportFault: (error: unknown) => void,
    private readonly isThreadSuspended: (threadId: string) => boolean,
    private readonly takeAdoption: (threadId: string, slotId: string) => TerminalAdoption | undefined,
  ) {}

  reconcile(session: ManagedTerminalSession): Promise<void> {
    const next = session.op.then(() => this.reconcileNow(session));
    session.op = next.catch((error: unknown) => { this.reportFault(error); });
    return session.op;
  }

  private async reconcileNow(session: ManagedTerminalSession): Promise<void> {
    while (true) {
      if (session.state === 'idle') {
        if (session.refs === 0) {
          this.store.dropIfUnused(session);
          return;
        }
        if (this.isThreadSuspended(session.threadId)) return;
        if (!session.startRequested) return;
        if (session.launch.kind === 'worker' && !session.launch.ptyId) return;
        await this.start(session);
        continue;
      }
      if (session.state === 'live') {
        if (session.refs !== 0 && !this.isThreadSuspended(session.threadId)) return;
        await this.close(session, this.outlivesItsView(session) ? 'detach' : 'terminate');
        continue;
      }
      if (session.state === 'closed') {
        if (session.refs === 0) {
          this.store.dropIfUnused(session);
          return;
        }
        if (this.isThreadSuspended(session.threadId)) return;
        if (!session.startRequested) return;
        this.store.transition(session, 'idle');
        continue;
      }
      return;
    }
  }

  private async start(session: ManagedTerminalSession): Promise<void> {
    const generation = ++session.generation;
    const adopted = this.takeAdoption(session.threadId, session.slotId);
    const wireId = adopted?.wireId
      ?? ((session.launch.kind === 'worker' && session.launch.ptyId) ? session.launch.ptyId : this.mintWireId());
    session.wireId = wireId;
    session.lastFailure = null;
    session.outputBytes = 0;
    session.lastOutputAt = 0;
    this.store.transition(session, 'starting');
    try {
      await this.runtime.start({
        threadId: session.threadId,
        slotId: session.slotId,
        cwd: session.cwd,
        launch: session.launch,
        generation,
        wireId,
        attach: adopted ? { offset: adopted.offset } : null,
        onData: (data) => {
          if (!this.isCurrent(session, generation, wireId)) return this.store.noteStaleCallback();
          this.store.recordOutput(session, data.length, Date.now());
          session.onData(data);
        },
        onExit: () => {
          if (!this.isCurrent(session, generation, wireId)) return this.store.noteStaleCallback();
          if (session.state === 'closing') return;
          session.wireId = null;
          if (session.launch.kind === 'agent' || session.launch.kind === 'agent-session') {
            session.startRequested = false;
          }
          this.store.transition(session, 'closed');
          void this.reconcile(session);
        },
      });
      if (this.isCurrent(session, generation, wireId)) {
        if (session.launch.kind === 'agent' && session.launch.prompt !== undefined) {
          session.launch = { ...session.launch, prompt: undefined };
        }
        this.store.transition(session, 'live');
      }
    } catch (error) {
      if (this.isCurrent(session, generation, wireId)) {
        session.wireId = null;
        session.startRequested = false;
        session.lastFailure = terminalFailureReason(error);
        this.store.transition(session, 'closed');
      }
      this.reportFault(error);
    }
  }

  /**
   * A supervised worker belongs to its run, not to the tab showing it. Dismissing the view only
   * detaches, so reopening it reaches the same running session. A shutdown, which withdraws the
   * request to run or suspends the thread, still ends the process.
   */
  private outlivesItsView(session: ManagedTerminalSession): boolean {
    if (this.isThreadSuspended(session.threadId)) return false;
    return session.keepProcess || (session.launch.kind === 'worker' && session.startRequested);
  }

  private async close(session: ManagedTerminalSession, how: 'terminate' | 'detach'): Promise<void> {
    const wireId = session.wireId;
    this.store.transition(session, 'closing');
    if (wireId) {
      try {
        await this.runtime.close(wireId, how);
      } catch (error) {
        this.reportFault(error);
      }
    }
    session.wireId = null;
    session.keepProcess = false;
    this.store.transition(session, 'closed');
  }

  private isCurrent(session: ManagedTerminalSession, generation: number, wireId: string): boolean {
    return session.generation === generation && session.wireId === wireId && session.state !== 'closed';
  }
}
