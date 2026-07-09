/**
 * SpeechScheduler — the sole owner of the speech channel (PLAN §1).
 *
 * Every spoken line in the session flows through here; nothing else may call
 * TTS directly, or two voices talk over each other. Jobs carry a priority
 * (answer > permission > narration) and the epoch they belong to: higher
 * priorities preempt the active job via its AbortSignal, stale epochs are
 * dropped before they ever reach TTS.
 * Data flow: VoxSession (answer chunks, permission prompts, narration turns)
 * → enqueue → priority queue → speak() → TTS/playback.
 */

import type { NarrationTurn } from './traceLogger.js';

/**
 * Speech classes, highest urgency first:
 * - `answer`     — the model replying to the user; preempts everything.
 * - `permission` — a blocking approval question; must beat ambient narration
 *                  but never talk over an in-flight answer.
 * - `narration`  — progress commentary; lowest, always preemptible.
 */
export type SpeechPriority = 'answer' | 'permission' | 'narration';

/** A speaking implementation: speak `nt`, honoring `signal` for barge-in. */
export type SpeakFn = (nt: NarrationTurn, signal: AbortSignal) => Promise<void> | void;

interface SpeechJob {
  nt: NarrationTurn;
  epoch: number;
  priority: number;
  order: number;
  controller: AbortController;
  resolve: () => void;
  /** per-job speaking override — permission prompts speak through their own
   * hook, not the default narration voice, but still queue like everyone else. */
  speak?: SpeakFn;
}

export interface SpeechSchedulerOptions {
  /** epoch gate — jobs from a superseded turn (barge-in happened) are dropped. */
  isCurrentEpoch(epoch: number): boolean;
  /** default speaking implementation for jobs without an override. */
  speak: SpeakFn;
}

// lower number = speaks first; keep the comment order in SpeechPriority in sync.
const PRIORITY: Record<SpeechPriority, number> = {
  answer: 0,
  permission: 1,
  narration: 2,
};

export class SpeechScheduler {
  private queue: SpeechJob[] = [];
  private current: SpeechJob | null = null;
  private order = 0;
  private pumping = false;
  private idleWaiters: Array<() => void> = [];

  constructor(private opts: SpeechSchedulerOptions) {}

  /**
   * Queue one spoken line. Resolves when the line finished speaking, was
   * preempted, or was dropped as stale — callers can await it either way.
   * `speak` overrides the default voice for this job only (permission prompts).
   */
  enqueue(
    nt: NarrationTurn,
    epoch: number,
    priority: SpeechPriority,
    speak?: SpeakFn,
  ): Promise<void> {
    if (!this.opts.isCurrentEpoch(epoch)) return Promise.resolve();

    return new Promise((resolve) => {
      const job: SpeechJob = {
        nt,
        epoch,
        priority: PRIORITY[priority],
        order: this.order++,
        controller: new AbortController(),
        resolve,
        speak,
      };
      this.queue.push(job);
      this.queue.sort((a, b) => a.priority - b.priority || a.order - b.order);

      // A more urgent arrival preempts the active job (e.g. the answer starts
      // while narration is mid-sentence): abort it, let the pump move on.
      if (this.current && job.priority < this.current.priority) {
        this.current.controller.abort();
      }
      void this.pump();
    });
  }

  /** Barge-in: abort the active job and drop everything queued. */
  cancelAll(): void {
    this.current?.controller.abort();
    for (const job of this.queue.splice(0)) {
      job.controller.abort();
      job.resolve();
    }
    this.resolveIdleIfDone();
  }

  /** Resolves when no speech is active or queued. */
  whenIdle(): Promise<void> {
    if (!this.current && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (!this.current && this.queue.length > 0) {
        const job = this.queue.shift()!;
        if (!this.opts.isCurrentEpoch(job.epoch) || job.controller.signal.aborted) {
          job.resolve();
          continue;
        }

        this.current = job;
        try {
          await (job.speak ?? this.opts.speak)(job.nt, job.controller.signal);
        } catch {
          // Speech is best-effort. Barge-in and provider/playback failures must
          // not wedge the scheduler or block the next turn.
        } finally {
          job.resolve();
          if (this.current === job) this.current = null;
        }
      }
    } finally {
      this.pumping = false;
      if (!this.current && this.queue.length > 0) void this.pump();
      this.resolveIdleIfDone();
    }
  }

  private resolveIdleIfDone(): void {
    if (this.current || this.queue.length > 0 || this.idleWaiters.length === 0) return;
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }
}
