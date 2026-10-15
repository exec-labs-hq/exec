/**
 * Physical exit ownership for one Canvas child process (contract 12.7).
 *
 * Logical channel termination, event-ingestion failure, a sent signal or an elapsed
 * grace period never prove that the child is gone. This owner observes only its
 * captured ChildProcess and resolves a close only after an actual exit.
 */

import type { ChildProcess } from 'node:child_process';

const FINAL_OBSERVATION_MS = 500;

export class ChildExitError extends Error {
  constructor() {
    super('The agent process did not stop.');
    this.name = 'ChildExitError';
  }
}

type OwnedChild = Pick<ChildProcess,
  'pid' | 'exitCode' | 'signalCode' | 'stdin' | 'kill' | 'once' | 'off' | 'on'>;

export class ChildExitOwner {
  private exitSeen = false;
  private spawnFailed = false;
  private attempted = false;
  private attempt: Promise<void> | undefined;

  constructor(private readonly child: OwnedChild) {
    child.once('exit', () => { this.exitSeen = true; });
    child.on('error', () => { if (child.pid === undefined) this.spawnFailed = true; });
  }

  /** An observed exit event, an actual exit code or signal, or a failed spawn with no pid. */
  get exited(): boolean {
    return this.exitSeen
      || this.child.exitCode !== null
      || this.child.signalCode !== null
      || (this.spawnFailed && this.child.pid === undefined);
  }

  /**
   * Concurrent calls share one attempt. The first closes stdin, waits `graceMs`,
   * sends SIGKILL if needed, then observes exit for 500 ms. A later manual retry
   * (after a failure) signals the same child and observes for at most 500 ms.
   */
  close(graceMs = 2_000): Promise<void> {
    if (this.exited) return Promise.resolve();
    if (this.attempt) return this.attempt;
    const attempt = this.run(graceMs).finally(() => {
      if (this.attempt === attempt) this.attempt = undefined;
    });
    this.attempt = attempt;
    return attempt;
  }

  private async run(graceMs: number): Promise<void> {
    const retry = this.attempted;
    this.attempted = true;
    if (retry) {
      this.signal('SIGKILL');
    } else {
      try { this.child.stdin?.end(); } catch { /* exit observation decides */ }
      if (!(await this.observe(graceMs))) this.signal('SIGKILL');
    }
    if (!(await this.observe(FINAL_OBSERVATION_MS))) throw new ChildExitError();
  }

  private signal(value: NodeJS.Signals): void {
    if (this.exited) return;
    try { this.child.kill(value); } catch { /* exit observation decides */ }
  }

  private observe(timeoutMs: number): Promise<boolean> {
    if (this.exited) return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (value: boolean): void => {
        clearTimeout(timer);
        this.child.off('exit', onExit);
        this.child.off('error', onError);
        resolve(value);
      };
      const onExit = (): void => finish(true);
      const onError = (): void => { if (this.exited) finish(true); };
      const timer = setTimeout(() => finish(this.exited), timeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      this.child.once('exit', onExit);
      this.child.on('error', onError);
    });
  }
}
