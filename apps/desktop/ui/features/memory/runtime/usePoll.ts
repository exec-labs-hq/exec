import { useEffect } from 'react';
import { useLatestCallback } from './useLatestCallback.js';

const MAX_BACKOFF_MS = 30_000;

/**
 * Runs `tick` again and again, `intervalMs` apart, until `intervalMs` is null.
 * One tick runs at a time. It waits while the window is hidden and backs off
 * after failures. The signal aborts when polling stops or its inputs change, so
 * a tick can drop an answer nobody is waiting for any more.
 */
export function usePoll(tick: (signal: AbortSignal) => Promise<void>, intervalMs: number | null): void {
  const latest = useLatestCallback(tick);
  useEffect(() => {
    if (intervalMs === null) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let failures = 0;
    const schedule = (): void => {
      timer = window.setTimeout(run, Math.min(intervalMs * 2 ** failures, MAX_BACKOFF_MS));
    };
    const run = async (): Promise<void> => {
      if (!document.hidden) {
        try {
          await latest(controller.signal);
          failures = 0;
        } catch {
          failures += 1;
        }
      }
      if (!controller.signal.aborted) schedule();
    };
    schedule();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [intervalMs, latest]);
}
