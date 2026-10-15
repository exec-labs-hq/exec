/** One writer owns the destination; newer requests replace its pending revision. */
export class CoalescedWriter {
  private active?: Promise<void>;
  private dirty = false;

  constructor(private readonly write: () => Promise<void>) {}

  request(): Promise<void> {
    this.dirty = true;
    if (!this.active) this.active = this.run();
    return this.active;
  }

  /** Await existing writes without requesting another revision. */
  settle(): Promise<void> {
    return this.active ?? Promise.resolve();
  }

  private async run() {
    // Establish active ownership before invoking a callback that can throw.
    await Promise.resolve();
    try {
      while (this.dirty) {
        this.dirty = false;
        try {
          await this.write();
        } catch (error) {
          this.dirty = true;
          throw error;
        }
      }
    } finally {
      this.active = undefined;
    }
  }
}
