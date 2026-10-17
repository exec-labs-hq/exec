const MAX_TASKS = 128;

/** Expected cancellation at the host ownership boundary, distinct from task failure. */
export class HostDisposedError extends Error {
  constructor() { super('Test host is disposed'); this.name = 'HostDisposedError'; }
}

/** Test-host background work is owned and drained before resource disposal. */
export class OwnedTasks {
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly pending = new Set<Promise<void>>();
  private readonly errors: unknown[] = [];
  disposed = false;

  schedule(delayMs: number, task: () => Promise<unknown>): void {
    if (this.disposed) throw new HostDisposedError();
    if (this.errors.length) throw new AggregateError(this.errors, 'Test-host background work failed');
    if (this.timers.size + this.pending.size >= MAX_TASKS) throw new Error('Test-host task queue is full');
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (this.disposed) return;
      const pending = Promise.resolve().then(task).then(() => undefined).catch((error: unknown) => {
        // Existing tasks can reach an IPC/scheduling boundary while teardown drains them.
        if (!(this.disposed && error instanceof HostDisposedError)) this.errors.push(error);
      }).finally(() => { this.pending.delete(pending); });
      this.pending.add(pending);
    }, delayMs);
    this.timers.add(timer);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    await Promise.all(this.pending);
    if (this.errors.length) throw new AggregateError(this.errors, 'Test-host background work failed');
  }
}
