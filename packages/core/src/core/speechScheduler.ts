/**
 * SpeechScheduler — the sole owner of the speech channel (PLAN §1).
 *
 * Every spoken line in the session flows through here; nothing else may call
 * TTS directly, or two voices talk over each other. Jobs carry a production
 * speech kind, an epoch, and optional dedupe/cooldown policy: the preemption
 * matrix decides which active lines may be cut short, stale jobs are dropped
 * before TTS, and repeated progress/backchannel lines can be suppressed.
 * Data flow: VoxSession / Live Host → enqueue → policy queue → speak() →
 * TTS/playback.
 */

import type { NarrationTurn } from './traceLogger.js';

/**
 * Production speech classes. The Live Host uses these instead of raw "say this"
 * priority buckets so permission, correction, progress, and worker outcomes can
 * coexist without collisions.
 */
export type SpeechKind =
  | 'user_control'
  | 'permission'
  | 'clarification'
  | 'correction'
  | 'direct_answer'
  | 'worker_result'
  | 'worker_blocker'
  | 'host_progress'
  | 'backchannel'
  | 'narration';

export type SpeechStalePolicy = 'drop' | 'keep_if_terminal' | 'replace_same_key';

export interface SpeechJobOptions {
  kind: SpeechKind;
  /** Coalesce equivalent queued jobs, usually per task or event family. */
  dedupeKey?: string;
  /** Default drops stale epoch work; terminal worker outcomes may opt to survive. */
  stalePolicy?: SpeechStalePolicy;
  /** Suppress repeated low-value jobs for this key/kind within the window. */
  cooldownMs?: number;
}

/** A speaking implementation: speak `nt`, honoring `signal` for barge-in. */
export type SpeakFn = (nt: NarrationTurn, signal: AbortSignal) => Promise<void> | void;

interface SpeechJob {
  nt: NarrationTurn;
  epoch: number;
  kind: SpeechKind;
  order: number;
  controller: AbortController;
  resolve: () => void;
  dedupeKey?: string;
  stalePolicy: SpeechStalePolicy;
  /** per-job speaking override — permission prompts speak through their own
   * hook, not the default narration voice, but still queue like everyone else. */
  speak?: SpeakFn;
}

export interface SpeechSchedulerOptions {
  /** epoch gate — jobs from a superseded turn (barge-in happened) are dropped. */
  isCurrentEpoch(epoch: number): boolean;
  /** default speaking implementation for jobs without an override. */
  speak: SpeakFn;
  /** Test seam for cooldown behavior. */
  now?: () => number;
}

// Lower number = speaks first when jobs are only queued. Active preemption is
// stricter and uses PREEMPTION below so prompts do not cut off protected speech.
const QUEUE_RANK: Record<SpeechKind, number> = {
  user_control: 0,
  permission: 1,
  clarification: 2,
  correction: 2,
  direct_answer: 3,
  worker_blocker: 4,
  worker_result: 5,
  host_progress: 6,
  backchannel: 7,
  narration: 8,
};

const PREEMPTION: Record<SpeechKind, readonly SpeechKind[]> = {
  user_control: [
    'permission',
    'clarification',
    'correction',
    'direct_answer',
    'worker_result',
    'worker_blocker',
    'host_progress',
    'backchannel',
    'narration',
  ],
  permission: ['host_progress', 'backchannel', 'narration'],
  clarification: ['host_progress', 'backchannel', 'narration'],
  correction: ['host_progress', 'backchannel', 'narration'],
  direct_answer: ['host_progress', 'backchannel', 'narration'],
  worker_blocker: ['host_progress', 'backchannel', 'narration'],
  worker_result: ['host_progress', 'backchannel', 'narration'],
  host_progress: ['backchannel', 'narration'],
  backchannel: [],
  narration: [],
};

const TERMINAL_KINDS = new Set<SpeechKind>(['worker_result', 'worker_blocker']);

export class SpeechScheduler {
  private queue: SpeechJob[] = [];
  private current: SpeechJob | null = null;
  private order = 0;
  private pumping = false;
  private idleWaiters: Array<() => void> = [];
  private cooldowns = new Map<string, number>();

  constructor(private opts: SpeechSchedulerOptions) {}

  /**
   * Queue one spoken line. Resolves when the line finished speaking, was
   * preempted, or was dropped as stale — callers can await it either way.
   * `speak` overrides the default voice for this job only (permission prompts).
   */
  enqueue(
    nt: NarrationTurn,
    epoch: number,
    options: SpeechKind | SpeechJobOptions,
    speak?: SpeakFn,
  ): Promise<void> {
    const jobOptions = typeof options === 'string' ? { kind: options } : options;
    const stalePolicy = jobOptions.stalePolicy ?? 'drop';
    if (!this.isFreshEnough(epoch, jobOptions.kind, stalePolicy)) return Promise.resolve();

    const cooldownKey = jobOptions.dedupeKey ?? jobOptions.kind;
    if (jobOptions.cooldownMs && !this.cooldownAllows(cooldownKey, jobOptions.cooldownMs)) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      if (jobOptions.dedupeKey) {
        this.replaceQueuedDuplicates(jobOptions.dedupeKey);
      }
      const job: SpeechJob = {
        nt,
        epoch,
        kind: jobOptions.kind,
        order: this.order++,
        controller: new AbortController(),
        resolve,
        dedupeKey: jobOptions.dedupeKey,
        stalePolicy,
        speak,
      };
      if (jobOptions.cooldownMs) this.cooldowns.set(cooldownKey, this.now());
      this.queue.push(job);
      this.queue.sort((a, b) => QUEUE_RANK[a.kind] - QUEUE_RANK[b.kind] || a.order - b.order);

      // A permitted arrival preempts the active job (for example, a correction
      // can cut off progress, but a permission prompt does not cut off an active
      // direct answer).
      if (this.current && PREEMPTION[job.kind].includes(this.current.kind)) {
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
        if (
          !this.isFreshEnough(job.epoch, job.kind, job.stalePolicy) ||
          job.controller.signal.aborted
        ) {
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

  private replaceQueuedDuplicates(dedupeKey: string): void {
    const kept: SpeechJob[] = [];
    for (const job of this.queue) {
      if (job.dedupeKey === dedupeKey) {
        job.controller.abort();
        job.resolve();
      } else {
        kept.push(job);
      }
    }
    this.queue = kept;
  }

  private isFreshEnough(
    epoch: number,
    kind: SpeechKind,
    stalePolicy: SpeechStalePolicy,
  ): boolean {
    if (this.opts.isCurrentEpoch(epoch)) return true;
    return stalePolicy === 'keep_if_terminal' && TERMINAL_KINDS.has(kind);
  }

  private cooldownAllows(key: string, cooldownMs: number): boolean {
    const now = this.now();
    const last = this.cooldowns.get(key);
    return last === undefined || now - last >= cooldownMs;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }
}
