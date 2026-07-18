/**
 * WorkerPoolRunner — optional capped parallel execution for background tasks.
 *
 * This runner is the future multi-worker path. It keeps the safe default
 * `maxWorkers = 1`, asks ResourceLockManager before launch, and releases locks
 * after each task settles. Data flow: TaskSupervisor queued tasks -> locks ->
 * execute callback -> task lifecycle events.
 */

import type { BackgroundWorkerRunResult } from './backgroundWorkerRunner.js';
import type { ResourceRequest } from './modelRouter.js';
import { ResourceLockManager, type ResourceLease } from './resourceLockManager.js';
import type { TaskSnapshot, TaskSupervisor } from './taskSupervisor.js';

export interface WorkerPoolExecution {
  task: TaskSnapshot;
  signal: AbortSignal;
}

export interface WorkerPoolRunnerOptions {
  tasks: TaskSupervisor;
  execute: (execution: WorkerPoolExecution) => Promise<BackgroundWorkerRunResult>;
  maxWorkers?: number;
  locks?: ResourceLockManager;
  planResources?: (task: TaskSnapshot) => readonly ResourceRequest[];
  onActiveTasksChange?: (taskIds: readonly string[]) => void;
}

interface ActiveWorker {
  taskId: string;
  controller: AbortController;
  lease?: ResourceLease;
}

/** Capped worker pool that remains single-worker unless configured otherwise. */
export class WorkerPoolRunner {
  private readonly maxWorkers: number;
  private readonly locks: ResourceLockManager;
  private readonly planResources: (task: TaskSnapshot) => readonly ResourceRequest[];
  private active = new Map<string, ActiveWorker>();
  private running = false;

  constructor(private readonly opts: WorkerPoolRunnerOptions) {
    this.maxWorkers = Math.max(1, Math.floor(opts.maxWorkers ?? 1));
    this.locks = opts.locks ?? new ResourceLockManager();
    this.planResources = opts.planResources ?? (() => []);
  }

  /** Start draining queued tasks up to the configured cap. */
  start(): void {
    this.running = true;
    this.pump();
  }

  /** Abort active work and stop launching new work. */
  stop(): void {
    this.running = false;
    for (const worker of this.active.values()) worker.controller.abort();
  }

  /** Number of currently executing worker tasks. */
  get activeCount(): number {
    return this.active.size;
  }

  /** Active task ids in launch order. */
  activeTaskIds(): string[] {
    return [...this.active.keys()];
  }

  private pump(): void {
    if (!this.running) return;
    while (this.active.size < this.maxWorkers) {
      const queued = this.opts.tasks.nextQueued();
      if (!queued) break;
      const resources = this.planResources(queued);
      const acquire = this.locks.acquire(queued.id, resources);
      if (!acquire.ok) break;

      const claimed = this.opts.tasks.claimQueued(queued.id);
      if (!claimed) {
        this.locks.release(acquire.lease.id);
        continue;
      }

      const controller = new AbortController();
      this.active.set(claimed.id, {
        taskId: claimed.id,
        controller,
        lease: acquire.lease,
      });
      this.publishActive();
      void this.run(claimed, controller, acquire.lease);
    }
  }

  private async run(
    task: TaskSnapshot,
    controller: AbortController,
    lease: ResourceLease,
  ): Promise<void> {
    try {
      const result = await this.opts.execute({ task, signal: controller.signal });
      if (controller.signal.aborted) {
        this.opts.tasks.cancel(task.id, result.summary || 'background worker cancelled', {
          source: 'system',
        });
      } else if (result.ok) {
        this.opts.tasks.complete(
          task.id,
          result.summary || 'background worker completed',
          result.detail,
          { source: 'worker' },
        );
      } else {
        this.opts.tasks.fail(
          task.id,
          result.summary || 'background worker failed',
          result.detail,
          { source: 'worker' },
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.opts.tasks.fail(task.id, message || 'background worker failed', undefined, {
        source: 'worker',
      });
    } finally {
      this.locks.release(lease.id);
      this.active.delete(task.id);
      this.publishActive();
      this.pump();
    }
  }

  private publishActive(): void {
    this.opts.onActiveTasksChange?.(this.activeTaskIds());
  }
}
