import { clearTimeout, setTimeout } from "node:timers";
import { logWarn } from "./log";

export const PREVIEW_IDLE_MS = 5_000;
export const PREVIEW_MAX_STALENESS_MS = 15_000;

const NO_LOGGED_ERROR = Symbol("no-logged-error");

/**
 * Coalesces derived `preview.png` renders behind a 5s idle debounce and 15s max-staleness cap
 * so thumbnail encoding never contends with 500ms durable saves or interactive edits.
 */
export class PreviewJob {
  private idleTimer?: ReturnType<typeof setTimeout>;
  private maxTimer?: ReturnType<typeof setTimeout>;
  private active?: Promise<void>;
  private dirty = false;
  private closing = false;
  private closed = false;
  private cancelEpoch = 0;
  private scheduledRevision = -1;
  private completedRevision = -1;
  private lastLoggedError: unknown = NO_LOGGED_ERROR;

  constructor(
    private readonly render: (
      shouldWrite: () => boolean,
    ) => Promise<number | null | void>,
  ) {}

  get isDirty(): boolean {
    return this.dirty;
  }

  schedule(revision?: number): void {
    if (this.closed || this.closing) return;
    if (revision !== undefined) {
      if (
        revision <= this.completedRevision &&
        revision <= this.scheduledRevision
      ) {
        return;
      }
      this.scheduledRevision = Math.max(this.scheduledRevision, revision);
    }
    this.dirty = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.onTimer(), PREVIEW_IDLE_MS);
    this.maxTimer ??= setTimeout(
      () => this.onTimer(),
      PREVIEW_MAX_STALENESS_MS,
    );
  }

  deferIdle(): void {
    if (this.closed || this.closing || !this.dirty || !this.idleTimer) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.onTimer(), PREVIEW_IDLE_MS);
  }

  cancel(): void {
    this.clearTimers();
    this.dirty = false;
    this.cancelEpoch += 1;
  }

  flush(): Promise<void> {
    this.clearTimers();
    if (this.closed) return Promise.resolve();
    this.dirty = true;
    return this.drainPending();
  }

  flushBackground(): void {
    if (this.closed || this.closing || !this.dirty) return;
    this.clearTimers();
    void this.drainPending().catch((error: unknown) =>
      this.logFailureOnce(error),
    );
  }

  async close(discard = false): Promise<void> {
    this.clearTimers();
    if (discard) {
      this.closed = true;
      this.dirty = false;
      this.cancelEpoch += 1;
      await this.active?.catch(() => undefined);
      return;
    }
    this.closing = true;
    try {
      if (this.dirty) {
        await this.drainPending().catch((error: unknown) =>
          this.logFailureOnce(error),
        );
      } else if (this.active) {
        await this.active.catch((error: unknown) => this.logFailureOnce(error));
      }
    } finally {
      this.closed = true;
    }
  }

  private onTimer(): void {
    this.clearTimers();
    if (this.closed || !this.dirty) return;
    void this.drainPending().catch((error: unknown) =>
      this.logFailureOnce(error),
    );
  }

  private drainPending(): Promise<void> {
    if (!this.active) {
      const run = this.runLoop().finally(() => {
        if (this.active === run) this.active = undefined;
      });
      this.active = run;
    }
    return this.active;
  }

  private async runLoop(): Promise<void> {
    await Promise.resolve();
    while (this.dirty && !this.closed) {
      this.clearTimers();
      this.dirty = false;
      const targetRevision = this.scheduledRevision;
      const epoch = this.cancelEpoch;
      const shouldWrite = () => !this.closed && this.cancelEpoch === epoch;
      if (!shouldWrite()) return;
      const renderedRevision = await this.render(shouldWrite);
      if (shouldWrite()) {
        const completed =
          typeof renderedRevision === "number"
            ? renderedRevision
            : targetRevision;
        if (completed >= 0) {
          this.completedRevision = Math.max(this.completedRevision, completed);
        }
      }
    }
  }

  private clearTimers(): void {
    clearTimeout(this.idleTimer);
    clearTimeout(this.maxTimer);
    this.idleTimer = undefined;
    this.maxTimer = undefined;
  }

  private logFailureOnce(error: unknown): void {
    if (this.lastLoggedError === error) return;
    this.lastLoggedError = error;
    logWarn("canvas-preview", "Canvas preview could not refresh.");
  }
}
