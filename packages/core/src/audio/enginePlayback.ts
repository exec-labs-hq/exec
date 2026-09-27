import { MAX_ACTIVE_PLAYS, type PlayIdentity } from '../protocol/engine.js';

/** Rejection type for plays killed by a barge-in flush. */
export class EngineFlushedError extends Error {
  constructor(id: number) {
    super(`utterance ${id} flushed`);
    this.name = 'EngineFlushedError';
  }
}

export class EnginePlaybackTimeoutError extends Error {
  constructor(id: number) {
    super(`utterance ${id} playback acknowledgement timed out`);
    this.name = 'EnginePlaybackTimeoutError';
  }
}

/** A terminal playback failure reported by exec-audiod for one utterance. */
export class EnginePlaybackError extends Error {
  constructor(id: number, message: string) {
    super(`utterance ${id} failed: ${message}`);
    this.name = 'EnginePlaybackError';
  }
}

interface PendingPlayback {
  identity: PlayIdentity;
  resolve: () => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout | null;
}

export interface PlaybackStart {
  identity: PlayIdentity;
  done: Promise<void>;
}

/** Owns the terminal state of active play requests and their acknowledgement timers. */
export class PlaybackLifecycle {
  private readonly pending = new Map<number, PendingPlayback>();
  private nextGeneration = 1;

  start(id: number): PlaybackStart {
    if (!Number.isSafeInteger(id) || id < 0 || id > 0xffff_ffff) {
      throw new Error(`utterance id ${id} is outside the engine wire range`);
    }
    if ([...this.pending.values()].some((play) => play.identity.id === id)) {
      throw new Error(`utterance id ${id} already playing`);
    }
    if (this.pending.size >= MAX_ACTIVE_PLAYS) {
      throw new Error(`playback capacity reached (${MAX_ACTIVE_PLAYS} active utterances)`);
    }
    if (this.nextGeneration > Number.MAX_SAFE_INTEGER) {
      throw new Error('engine playback generation space exhausted');
    }

    const identity = { id, generation: this.nextGeneration++ };
    const done = new Promise<void>((resolve, reject) => {
      this.pending.set(identity.generation, { identity, resolve, reject, timer: null });
    });
    // Flush or process death may reject while the caller still awaits chunks.
    done.catch(() => undefined);
    return { identity, done };
  }

  isActive(identity: PlayIdentity): boolean {
    return this.pendingFor(identity) !== undefined;
  }

  /** Remove a play whose upstream chunk source threw, without settling it twice. */
  dropFromStream(identity: PlayIdentity): boolean {
    const pending = this.pendingFor(identity);
    if (!pending) return false;
    this.pending.delete(identity.generation);
    return true;
  }

  armTimeout(identity: PlayIdentity, timeoutMs: number, onTimeout: () => void): void {
    const pending = this.pendingFor(identity);
    if (!pending) return;
    pending.timer = setTimeout(() => {
      this.reject(identity, new EnginePlaybackTimeoutError(identity.id));
      onTimeout();
    }, timeoutMs);
  }

  resolve(identity: PlayIdentity): void {
    const pending = this.pendingFor(identity);
    if (!pending) return;
    this.pending.delete(identity.generation);
    if (pending.timer) clearTimeout(pending.timer);
    pending.resolve();
  }

  reject(identity: PlayIdentity, error: Error): void {
    const pending = this.pendingFor(identity);
    if (!pending) return;
    this.pending.delete(identity.generation);
    if (pending.timer) clearTimeout(pending.timer);
    pending.reject(error);
  }

  rejectAll(errorFor: (identity: PlayIdentity) => Error): void {
    for (const { identity } of [...this.pending.values()]) {
      this.reject(identity, errorFor(identity));
    }
  }

  private pendingFor(identity: PlayIdentity): PendingPlayback | undefined {
    const pending = this.pending.get(identity.generation);
    return pending?.identity.id === identity.id ? pending : undefined;
  }
}
