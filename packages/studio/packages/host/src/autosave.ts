import { setTimeout, clearTimeout } from "node:timers";
export class Autosave {
  private idle?: ReturnType<typeof setTimeout>;
  private maximum?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  dirty = false;
  paused = false;
  private revision = 0;
  constructor(
    private readonly save: () => Promise<void>,
    private readonly failed: (error: unknown) => void,
  ) {}
  changed() {
    this.dirty = true;
    this.revision++;
    if (this.paused) return;
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      void this.flush().catch(this.failed);
    }, 500);
    this.maximum ??= setTimeout(() => {
      void this.flush().catch(this.failed);
    }, 3000);
  }
  flush(): Promise<void> {
    this.clearTimers();
    this.running ??= this.drain().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }
  private async drain() {
    await Promise.resolve();
    while (this.dirty && !this.paused) {
      this.clearTimers();
      const revision = this.revision;
      await this.save();
      if (this.revision === revision) this.dirty = false;
    }
  }
  stop() {
    this.clearTimers();
    this.paused = true;
  }
  /** Stop scheduling writes and retain only a save already in progress. */
  settle(): Promise<void> {
    this.stop();
    return this.running ?? Promise.resolve();
  }
  private clearTimers() {
    clearTimeout(this.idle);
    clearTimeout(this.maximum);
    this.idle = this.maximum = undefined;
  }
}
