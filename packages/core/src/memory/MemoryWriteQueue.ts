/**
 * MemoryWriteQueue — bounded, non-blocking write path in front of a
 * `MemoryClient` (feature spec T5 / technical PRD "Write Queue").
 *
 * `enqueue()` never awaits the underlying engine: it returns as soon as the
 * job is accepted into the in-memory queue (<2 ms target on the voice hot
 * path). A background drain loop hands jobs to `client.enqueueWrite()` one at
 * a time. When the queue is at capacity, low-priority jobs are dropped first
 * (never high-priority ones) so a burst of trace writes cannot starve a
 * "forget"-adjacent or user-authored fact.
 */

import type { MemoryClient } from './MemoryClient.js';
import type { MemoryWriteJob } from './types.js';

export interface MemoryWriteQueueOptions {
  /** Max jobs held in memory at once. Default 500. */
  capacity?: number;
  /** Called whenever a job is dropped instead of enqueued (metrics/telemetry). */
  onDrop?: (job: MemoryWriteJob, reason: 'capacity') => void;
  /** Called when a drained job's write fails (best-effort logging only). */
  onError?: (job: MemoryWriteJob, err: unknown) => void;
}

const PRIORITY_RANK: Record<MemoryWriteJob['priority'], number> = {
  low: 0,
  normal: 1,
  high: 2,
};

export class MemoryWriteQueue {
  private queue: MemoryWriteJob[] = [];
  private draining = false;
  private readonly capacity: number;
  private readonly onDrop?: (job: MemoryWriteJob, reason: 'capacity') => void;
  private readonly onError?: (job: MemoryWriteJob, err: unknown) => void;
  private droppedCount = 0;

  constructor(
    private readonly client: MemoryClient,
    opts: MemoryWriteQueueOptions = {},
  ) {
    this.capacity = opts.capacity ?? 500;
    this.onDrop = opts.onDrop;
    this.onError = opts.onError;
  }

  get depth(): number {
    return this.queue.length;
  }

  get dropped(): number {
    return this.droppedCount;
  }

  /**
   * Enqueue a write job. Synchronous fast path: push (or drop-oldest-low),
   * then kick a fire-and-forget drain. Never throws, never awaited by callers
   * on the hot path.
   */
  enqueue(job: MemoryWriteJob): void {
    if (this.queue.length < this.capacity) {
      this.queue.push(job);
    } else {
      // At capacity: drop this job if it's low priority, otherwise evict the
      // lowest-priority job already queued (oldest among ties) to make room.
      if (job.priority === 'low') {
        this.droppedCount++;
        this.onDrop?.(job, 'capacity');
        return;
      }
      let victimIdx = -1;
      let victimRank = Infinity;
      for (let i = 0; i < this.queue.length; i++) {
        const rank = PRIORITY_RANK[this.queue[i].priority];
        if (rank < victimRank) {
          victimRank = rank;
          victimIdx = i;
        }
      }
      if (victimIdx === -1 || PRIORITY_RANK[job.priority] <= victimRank) {
        this.droppedCount++;
        this.onDrop?.(job, 'capacity');
        return;
      }
      const [victim] = this.queue.splice(victimIdx, 1);
      this.droppedCount++;
      this.onDrop?.(victim, 'capacity');
      this.queue.push(job);
    }
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (;;) {
        const job = this.queue.shift();
        if (!job) break;
        try {
          await this.client.enqueueWrite(job);
        } catch (err) {
          this.onError?.(job, err);
        }
      }
    } finally {
      this.draining = false;
    }
  }
}
