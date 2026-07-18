/**
 * BackgroundWorkerRunner — asynchronous task execution for the Live Host.
 *
 * The Live Host creates and updates `TaskSupervisor` tasks synchronously, then
 * this runner consumes queued work without making user input wait. Execution is
 * serialized because the current `Kernel` owns one mutable session context.
 * Data flow: TaskSupervisor queued task -> runner -> Kernel.runTurn callback ->
 * task lifecycle transition.
 */

import {
  isTerminalTaskState,
  type TaskSnapshot,
  type TaskSupervisor,
} from './taskSupervisor.js';

/** Input passed to the kernel-backed worker execution callback. */
export interface BackgroundWorkerRunInput {
  task: TaskSnapshot;
  signal: AbortSignal;
}

/** Result returned after a worker task finishes its kernel turn. */
export interface BackgroundWorkerRunResult {
  ok: boolean;
  summary?: string;
  detail?: string;
}

/** Dependencies for the background runner. */
export interface BackgroundWorkerRunnerOptions {
  tasks: TaskSupervisor;
  execute(input: BackgroundWorkerRunInput): Promise<BackgroundWorkerRunResult>;
  onActiveTaskChange?: (taskId: string | null) => void;
}

/** Serialized background worker queue that keeps live routing non-blocking. */
export class BackgroundWorkerRunner {
  private pumping = false;
  private activeTaskId: string | null = null;
  private activeAbort: AbortController | null = null;
  private readonly unsubscribe: () => void;

  constructor(private readonly opts: BackgroundWorkerRunnerOptions) {
    this.unsubscribe = this.opts.tasks.subscribe((tasks) => this.onTasksChanged(tasks));
  }

  /** True while a task is currently executing through the kernel. */
  get active(): boolean {
    return this.activeTaskId !== null;
  }

  /** Wake the runner if there is queued work. Safe to call repeatedly. */
  start(): void {
    this.schedule();
  }

  /** Stop observing tasks and abort active execution. */
  stop(): void {
    this.unsubscribe();
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.setActiveTask(null);
  }

  private onTasksChanged(tasks: readonly TaskSnapshot[]): void {
    const active = this.activeTaskId
      ? tasks.find((task) => task.id === this.activeTaskId)
      : undefined;
    if (
      this.activeTaskId &&
      (!active || active.state === 'cancelled' || active.state === 'queued')
    ) {
      this.activeAbort?.abort();
    }
    if (!this.pumping && tasks.some((task) => task.state === 'queued')) {
      this.schedule();
    }
  }

  private schedule(): void {
    if (this.pumping) return;
    this.pumping = true;
    queueMicrotask(() => {
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    try {
      for (;;) {
        const next = this.opts.tasks.nextQueued();
        if (!next) return;
        await this.runOne(next.id);
      }
    } finally {
      this.pumping = false;
      if (this.opts.tasks.nextQueued()) this.schedule();
    }
  }

  private async runOne(taskId: string): Promise<void> {
    const claimed = this.opts.tasks.claimQueued(taskId);
    if (!claimed) return;

    const controller = new AbortController();
    this.activeAbort = controller;
    this.setActiveTask(claimed.id);
    this.opts.tasks.markRunning(
      claimed.id,
      'planning',
      'running background worker',
      undefined,
      { source: 'worker' },
    );

    let result: BackgroundWorkerRunResult;
    try {
      result = await this.opts.execute({ task: claimed, signal: controller.signal });
    } catch (err) {
      result = {
        ok: false,
        summary: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (this.activeAbort === controller) this.activeAbort = null;
      this.setActiveTask(null);
    }

    const latest = this.opts.tasks.get(claimed.id);
    if (!latest || isTerminalTaskState(latest.state)) return;
    if (latest.state === 'queued') return;
    if (controller.signal.aborted) {
      this.opts.tasks.cancel(claimed.id, 'cancelled background worker', { source: 'system' });
      return;
    }

    if (result.ok) {
      this.opts.tasks.complete(
        claimed.id,
        result.summary ?? 'background worker completed',
        result.detail,
        { source: 'worker' },
      );
    } else {
      this.opts.tasks.fail(
        claimed.id,
        result.summary ?? 'background worker failed',
        result.detail,
        { source: 'worker' },
      );
    }
  }

  private setActiveTask(taskId: string | null): void {
    this.activeTaskId = taskId;
    this.opts.onActiveTaskChange?.(taskId);
  }
}
