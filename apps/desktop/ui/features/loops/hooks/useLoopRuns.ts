import { useCallback, useEffect, useRef, useState } from 'react';

import { loopRunList } from '../api.js';
import type { LoopRun } from '../model/contracts.js';
import { appendRunPage } from '../model/run-page.js';
import type { LoopsStatus } from '../model/runtime.js';
import { on } from '../../../platform/tauri/events.js';

/** One newest-first page of Run history. */
const RUN_PAGE = 25;

export interface LoopRunsState {
  runs: LoopRun[];
  status: LoopsStatus;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
}

/**
 * One Loop's Runs, loaded only by the Runs tab. Cursor paging prevents rows
 * being skipped or repeated when a new Run is admitted while someone reads.
 */
export function useLoopRuns(loopId: string | null): LoopRunsState {
  const [runs, setRuns] = useState<LoopRun[]>([]);
  const [status, setStatus] = useState<LoopsStatus>('loading');
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (!loopId) {
      setRuns([]);
      setHasMore(false);
      setStatus('ready');
      return;
    }
    const current = ++generation.current;
    try {
      const next = await loopRunList(loopId, RUN_PAGE);
      if (current !== generation.current) return;
      setRuns(next);
      setHasMore(next.length === RUN_PAGE);
      setStatus('ready');
    } catch {
      if (current !== generation.current) return;
      setStatus('error');
    }
  }, [loopId]);

  const loadMore = useCallback(async () => {
    const last = runs[runs.length - 1];
    if (!loopId || !last || loadingMore) return;
    const current = generation.current;
    setLoadingMore(true);
    try {
      const next = await loopRunList(loopId, RUN_PAGE, {
        createdAtMs: last.createdAtMs,
        id: last.id,
      });
      // A refresh that started after this request owns the list now.
      if (current !== generation.current) return;
      setRuns((existing) => appendRunPage(existing, next));
      setHasMore(next.length === RUN_PAGE);
    } catch {
      // The page a person already has stays; the button can be tried again.
    } finally {
      setLoadingMore(false);
    }
  }, [loopId, runs, loadingMore]);

  useEffect(() => {
    void refresh();
    const listener = on('exec://loop-run-changed', () => void refresh());
    return () => {
      void listener.then((off) => off());
    };
  }, [refresh]);

  return { runs, status, hasMore, loadingMore, loadMore, refresh };
}
