export type CancelScheduledWork = () => void;

export interface GitStatusRefreshOptions<T> {
  load: () => Promise<T>;
  publish: (value: T) => void;
  reject: (reason: unknown) => void;
  schedule: (delayMs: number, work: () => void) => CancelScheduledWork;
  intervalMs: number;
}

export interface GitStatusRefreshController {
  start: () => void;
  refresh: () => void;
  pause: () => void;
  resume: () => void;
  dispose: () => void;
}

/**
 * Owns freshness for one visible Working Tree.
 *
 * There is never more than one Git request in flight. Requests that arrive
 * while it runs collapse into one trailing read, and the earlier completion is
 * not published after a newer generation has been requested.
 */
export function createGitStatusRefreshController<T>(
  options: GitStatusRefreshOptions<T>,
): GitStatusRefreshController {
  let active = false;
  let disposed = false;
  let inFlight = false;
  let pending = false;
  let generation = 0;
  let cancelScheduled: CancelScheduledWork | null = null;

  const clearScheduled = (): void => {
    cancelScheduled?.();
    cancelScheduled = null;
  };

  function scheduleNext(): void {
    clearScheduled();
    if (!active || disposed) return;
    cancelScheduled = options.schedule(options.intervalMs, refresh);
  }

  async function drain(): Promise<void> {
    if (!active || disposed || inFlight || !pending) return;
    inFlight = true;
    pending = false;
    const requestGeneration = generation;
    try {
      const value = await options.load();
      if (active && !disposed && requestGeneration === generation) options.publish(value);
    } catch (error) {
      if (active && !disposed && requestGeneration === generation) options.reject(error);
    } finally {
      inFlight = false;
      if (!active || disposed) return;
      if (pending) void drain();
      else scheduleNext();
    }
  }

  function refresh(): void {
    if (!active || disposed) return;
    generation += 1;
    pending = true;
    clearScheduled();
    void drain();
  }

  const pause = (): void => {
    if (!active || disposed) return;
    active = false;
    generation += 1;
    pending = false;
    clearScheduled();
  };

  const resume = (): void => {
    if (active || disposed) return;
    active = true;
    refresh();
  };

  const dispose = (): void => {
    if (disposed) return;
    pause();
    disposed = true;
  };

  return { start: resume, refresh, pause, resume, dispose };
}
