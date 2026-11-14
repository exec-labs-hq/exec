/**
 * Hangs up a call that nothing has happened on for a while.
 * Busy (the microphone open, the voice speaking, work running) pushes the deadline back instead.
 */
export class IdleTimer {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly idleMs: () => number,
    private readonly onIdle: () => void,
    private readonly busy: () => boolean,
  ) {}

  /** Something happened: start the wait again, or only stop waiting when `armed` is false (no call). */
  touch(armed: boolean): void {
    this.clear();
    if (!armed) return;
    this.timer = setTimeout(() => {
      if (this.busy()) this.touch(true);
      else this.onIdle();
    }, this.idleMs());
  }

  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
