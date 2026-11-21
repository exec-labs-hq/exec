import { useCallback, useEffect, useRef, useState } from 'react';

export type PolledQueryStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface PolledQuery<T> {
  /** The last good result, kept through later failures. */
  data: T | null;
  status: PolledQueryStatus;
  refresh: () => Promise<void>;
}

/**
 * Loads `fetch` for `key` and re-reads it every `intervalMs` while the page
 * is visible. Use it for data that changes on disk with no event.
 *
 * At most one request is in flight; a trigger that arrives meanwhile runs once
 * more afterwards. A response for a key the caller already left is dropped,
 * and an identical result keeps the previous object, so nothing re-renders.
 * A `null` key loads nothing.
 */
export function usePolledQuery<T>(
  key: string | null,
  fetch: () => Promise<T>,
  intervalMs: number,
): PolledQuery<T> {
  const [data, setData] = useState<T | null>(null);
  const [status, setStatus] = useState<PolledQueryStatus>('idle');
  const fetchRef = useRef(fetch);
  fetchRef.current = fetch;
  const token = useRef(0);
  const active = useRef(false);
  const inFlight = useRef(false);
  const rerun = useRef(false);
  const last = useRef('');

  const load = useCallback(async (): Promise<void> => {
    if (key === null || !active.current) return;
    if (inFlight.current) {
      rerun.current = true;
      return;
    }
    const mine = token.current;
    inFlight.current = true;
    if (last.current === '') setStatus((current) => (current === 'idle' ? 'loading' : current));
    try {
      const next = await fetchRef.current();
      if (mine !== token.current) return;
      const json = JSON.stringify(next);
      if (json !== last.current) {
        last.current = json;
        setData(next);
      }
      setStatus('ready');
    } catch {
      if (mine === token.current) setStatus('error');
    } finally {
      if (mine === token.current) {
        inFlight.current = false;
        if (rerun.current) {
          rerun.current = false;
          void load();
        }
      }
    }
  }, [key]);

  useEffect(() => {
    token.current += 1;
    const epoch = token.current;
    active.current = key !== null;
    inFlight.current = false;
    rerun.current = false;
    last.current = '';
    setData(null);
    setStatus(key !== null ? 'loading' : 'idle');
    if (key === null) return;

    void load();
    const refreshIfVisible = () => {
      if (epoch !== token.current) return;
      if (document.visibilityState === 'visible') void load();
    };
    const timer = setInterval(refreshIfVisible, intervalMs);
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      token.current += 1;
      active.current = false;
      inFlight.current = false;
      rerun.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [intervalMs, key, load]);

  return { data, status, refresh: load };
}
