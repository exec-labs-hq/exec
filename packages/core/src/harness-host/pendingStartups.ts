import { AdapterError, type AdapterSession, type HarnessAdapter } from './adapter.js';
import { MAX_ACTIVE_HARNESS_SESSIONS } from './outboundArbiter.js';

interface PendingReady {
  readonly adapter: HarnessAdapter;
  readonly session: AdapterSession;
}

/** One admitted startup remains owned until its adapter cleanup is confirmed. */
export class PendingStartup {
  private isCanceled = false;
  private isFinished = false;
  private hasStarted = false;
  private retainedReady: PendingReady | undefined;
  private closeAttempt: Promise<void> | undefined;
  private closeFailure: { readonly error: unknown } | undefined;
  private resolveSettled!: () => void;
  readonly settled = new Promise<void>((resolve) => { this.resolveSettled = resolve; });

  constructor(readonly sessionId: string) {}

  get canceled(): boolean { return this.isCanceled; }
  get ready(): PendingReady | undefined { return this.retainedReady; }

  started(): void {
    if (this.hasStarted || this.isFinished || this.isCanceled) throw startupCanceled();
    this.hasStarted = true;
  }

  attachReady(adapter: HarnessAdapter, session: AdapterSession, cleanupAttempt?: Promise<void>): void {
    if (!this.hasStarted || this.isFinished || this.retainedReady) {
      throw new AdapterError('internal_error', 'Exec could not safely connect this coding conversation.', true);
    }
    this.retainedReady = { adapter, session };
    if (cleanupAttempt) {
      this.closeAttempt = cleanupAttempt;
      void cleanupAttempt.then(
        () => { this.retainedReady = undefined; this.closeFailure = undefined; },
        (error: unknown) => { this.closeFailure = { error }; },
      ).finally(() => {
        if (this.closeAttempt === cleanupAttempt) this.closeAttempt = undefined;
      });
    }
  }

  async cancel(): Promise<void> {
    // A caller admitted before settlement shares the creation cleanup outcome.
    // A later explicit close may retry the exact retained ready owner once.
    const settledOnAdmission = this.isFinished;
    this.isCanceled = true;
    await this.settled;
    if (!settledOnAdmission && this.closeFailure) throw this.closeFailure.error;
    await this.closeReady();
  }

  closeReady(): Promise<void> {
    if (this.closeAttempt) return this.closeAttempt;
    const retained = this.retainedReady;
    if (!retained) return Promise.resolve();
    const attempt = Promise.resolve().then(() => retained.adapter.close(retained.session)).then(
      () => {
        if (this.retainedReady === retained) this.retainedReady = undefined;
        this.closeFailure = undefined;
      },
      (error: unknown) => {
        this.closeFailure = { error };
        throw error;
      },
    ).finally(() => {
      if (this.closeAttempt === attempt) this.closeAttempt = undefined;
    });
    this.closeAttempt = attempt;
    return attempt;
  }

  finish(): void {
    if (this.isFinished) return;
    this.isFinished = true;
    this.resolveSettled();
  }
}

/** No retired-id registry: only currently admitted physical startup owners. */
export class PendingStartups {
  private readonly owners = new Map<string, PendingStartup>();

  get size(): number { return this.owners.size; }

  reserve(sessionId: string): PendingStartup {
    if (this.owners.has(sessionId)) {
      throw new AdapterError('invalid_request', 'This coding conversation is already connecting.', true);
    }
    if (this.owners.size >= MAX_ACTIVE_HARNESS_SESSIONS) {
      throw new AdapterError('capacity_exhausted', 'Exec already has the maximum number of coding conversations connected.', true);
    }
    const owner = new PendingStartup(sessionId);
    this.owners.set(sessionId, owner);
    return owner;
  }

  get(sessionId: string): PendingStartup | undefined { return this.owners.get(sessionId); }

  values(): IterableIterator<PendingStartup> { return this.owners.values(); }

  release(owner: PendingStartup): void {
    if (this.owners.get(owner.sessionId) === owner) this.owners.delete(owner.sessionId);
  }
}

function startupCanceled(): AdapterError {
  return new AdapterError('invalid_request', 'This coding conversation was closed before it connected.', true);
}
