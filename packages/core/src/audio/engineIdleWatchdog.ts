/** Restarts a running engine when it stops producing any stdout traffic. */
export class EngineIdleWatchdog {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly timeoutMs: number,
    private readonly onTimeout: () => void,
  ) {}

  arm(running: boolean): void {
    this.clear();
    if (!running) return;
    this.timer = setTimeout(this.onTimeout, this.timeoutMs);
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
