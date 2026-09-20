import { useCallback, useEffect, useRef, useState } from 'react';
import { goalTabListWorkers } from '../api/goal-tab.js';
import type { GoalTabWorker } from '../model/goal-tab.js';

export interface GoalRunWorkersState {
  workers: GoalTabWorker[];
  status: 'loading' | 'ready' | 'error';
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => Promise<void>;
}

/** Reads bounded worker digest pages for the selected Run's repository thread. */
export function useGoalRunWorkers(threadId: string | null): GoalRunWorkersState {
  const [workers, setWorkers] = useState<GoalTabWorker[]>([]);
  const [cursor, setCursor] = useState('0:');
  const [hasMore, setHasMore] = useState(false);
  const [status, setStatus] = useState<GoalRunWorkersState['status']>('loading');
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);

  const read = useCallback(async (nextThreadId: string, since: string, append: boolean, current: number): Promise<void> => {
    const page = await goalTabListWorkers(nextThreadId, since);
    if (current !== generation.current) return;
    setWorkers((existing) => append ? appendWorkers(existing, page.workers) : page.workers);
    setCursor(page.cursor);
    setHasMore(page.hasMore);
    setStatus('ready');
  }, []);

  useEffect(() => {
    const current = ++generation.current;
    if (!threadId) {
      setWorkers([]);
      setCursor('0:');
      setHasMore(false);
      setStatus('ready');
      return;
    }
    setWorkers([]);
    setCursor('0:');
    setHasMore(false);
    setStatus('loading');
    void read(threadId, '0:', false, current).catch(() => {
      if (current === generation.current) setStatus('error');
    });
  }, [read, threadId]);

  const loadMore = useCallback(async (): Promise<void> => {
    if (!threadId || !hasMore || loadingMore) return;
    const current = generation.current;
    setLoadingMore(true);
    try {
      await read(threadId, cursor, true, current);
    } catch {
      // A delta cursor can be retried without losing the current worker rows.
    } finally {
      if (current === generation.current) setLoadingMore(false);
    }
  }, [cursor, hasMore, loadingMore, read, threadId]);

  return { workers, status, hasMore, loadingMore, loadMore };
}

function appendWorkers(existing: readonly GoalTabWorker[], next: readonly GoalTabWorker[]): GoalTabWorker[] {
  const byId = new Map(existing.map((worker) => [worker.workerId, worker]));
  for (const worker of next) byId.set(worker.workerId, worker);
  return [...byId.values()];
}
