import { useCallback, useEffect, useRef, useState } from 'react';
import { goalTabGet, goalTabListRuns } from '../api/goal-tab.js';
import type { GoalTabDetail, GoalTabRun } from '../model/goal-tab.js';

export type GoalTabStatus = 'loading' | 'ready' | 'error';

export interface GoalTabState {
  detail: GoalTabDetail | null;
  status: GoalTabStatus;
  error: string | null;
  loadingMoreRuns: boolean;
  refresh: () => Promise<void>;
  loadMoreRuns: () => Promise<void>;
}

export function useGoalTab(goalId: string): GoalTabState {
  const [detail, setDetail] = useState<GoalTabDetail | null>(null);
  const [status, setStatus] = useState<GoalTabStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [loadingMoreRuns, setLoadingMoreRuns] = useState(false);
  const detailRef = useRef<GoalTabDetail | null>(null);
  const generation = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    const current = ++generation.current;
    setStatus(detailRef.current ? 'ready' : 'loading');
    setError(null);
    try {
      const next = await goalTabGet(goalId);
      if (current !== generation.current) return;
      setDetail(next);
      detailRef.current = next;
      setStatus('ready');
    } catch (cause) {
      if (current !== generation.current) return;
      setStatus(detailRef.current ? 'ready' : 'error');
      setError(errorText(cause));
    }
  }, [goalId]);

  useEffect(() => {
    detailRef.current = null;
    setDetail(null);
    setError(null);
    void refresh();
  }, [refresh]);

  const loadMoreRuns = useCallback(async (): Promise<void> => {
    const cursor = detail?.runs.nextCursor;
    if (!cursor || loadingMoreRuns) return;
    const current = generation.current;
    setLoadingMoreRuns(true);
    try {
      const page = await goalTabListRuns(goalId, cursor);
      if (current !== generation.current) return;
      setDetail((previous) => {
        if (previous === null) return previous;
        const next = {
          ...previous,
          runs: { items: deduplicateRuns([...previous.runs.items, ...page.items]), nextCursor: page.nextCursor },
        };
        detailRef.current = next;
        return next;
      });
    } catch (cause) {
      if (current !== generation.current) return;
      setError(errorText(cause));
    } finally {
      if (current === generation.current) setLoadingMoreRuns(false);
    }
  }, [detail?.runs.nextCursor, goalId, loadingMoreRuns]);

  return { detail, status, error, loadingMoreRuns, refresh, loadMoreRuns };
}

function deduplicateRuns(runs: readonly GoalTabRun[]): GoalTabRun[] {
  const seen = new Set<string>();
  return runs.filter((run) => !seen.has(run.id) && seen.add(run.id));
}

function errorText(_cause: unknown): string {
  return 'Could not load this Goal. Try again.';
}
