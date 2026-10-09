import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listTrajectories } from '../api/client.js';
import type { TrajectoryRecord } from '../model/types.js';
import { normalizeEpochMs } from '../model/time.js';
import { useDebouncedValue } from './useDebouncedValue.js';

/** How long typing must pause before a search is sent. */
const SEARCH_DEBOUNCE_MS = 300;
/** Sessions per request; the server caps it as well. */
const PAGE_SIZE = 50;

export interface UseTrajectoryListOptions {
  activeProjectId?: string | null;
}

export type TrajectoryDateGroup =
  | 'Today'
  | 'Yesterday'
  | 'This week'
  | 'This month'
  | 'Earlier';

export interface GroupedTrajectories {
  group: TrajectoryDateGroup;
  trajectories: TrajectoryRecord[];
}

export function getDateGroup(timestampMs: number): TrajectoryDateGroup {
  const now = new Date();
  const date = new Date(timestampMs);

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86400000;
  const startOfWeek = startOfToday - 6 * 86400000;
  const startOfMonth = startOfToday - 29 * 86400000;

  if (timestampMs >= startOfToday) return 'Today';
  if (timestampMs >= startOfYesterday) return 'Yesterday';
  if (timestampMs >= startOfWeek) return 'This week';
  if (timestampMs >= startOfMonth) return 'This month';
  return 'Earlier';
}

export function useTrajectoryList({ activeProjectId }: UseTrajectoryListOptions = {}) {
  const projectId = activeProjectId ?? null;
  const [trajectories, setTrajectories] = useState<TrajectoryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadedScope, setLoadedScope] = useState<{ projectId: string | null; agentFilter: string } | null>(null);
  const requestSequence = useRef(0);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const settledQuery = useDebouncedValue(searchQuery.trim(), SEARCH_DEBOUNCE_MS);
  // Typed text not yet sent: the shown rows answer an older question.
  const searchPending = searchQuery.trim() !== settledQuery;
  const query = settledQuery === '' ? null : settledQuery;

  const fetchBatch = useCallback(
    async (cursor: string | null = null, append: boolean = false) => {
      const sequence = ++requestSequence.current;
      try {
        setLoading(true);
        setError(null);
        const data = await listTrajectories({
          project_id: projectId,
          harness_id: agentFilter === 'all' ? null : agentFilter,
          query,
          limit: PAGE_SIZE,
          cursor,
        });

        const rawList = data?.trajectories ?? [];
        const normalized = rawList.map((t) => ({
          ...t,
          started_at: normalizeEpochMs(t.started_at),
          ended_at: t.ended_at ? normalizeEpochMs(t.ended_at) : t.ended_at,
        }));

        if (sequence !== requestSequence.current) return;
        setTrajectories((curr) =>
          append ? [...curr, ...normalized] : normalized,
        );
        setNextCursor(data?.next_cursor ?? null);
        setLoadedScope({ projectId, agentFilter });
      } catch (err) {
        if (sequence !== requestSequence.current) return;
        setTrajectories([]);
        setNextCursor(null);
        setLoadedScope({ projectId, agentFilter });
        setError(err instanceof Error ? err.message : 'Failed to load trajectories');
      } finally {
        if (sequence === requestSequence.current) setLoading(false);
      }
    },
    [projectId, agentFilter, query],
  );

  useEffect(() => {
    void fetchBatch(null, false);
  }, [fetchBatch]);

  const loadMore = useCallback(() => {
    if (nextCursor && !loading) {
      void fetchBatch(nextCursor, true);
    }
  }, [fetchBatch, nextCursor, loading]);

  const currentScope = loadedScope?.projectId === projectId && loadedScope.agentFilter === agentFilter;
  // Search is answered by the server over every session; nothing here filters rows.
  const visibleTrajectories = useMemo(
    () => (currentScope ? trajectories : []),
    [currentScope, trajectories],
  );

  const grouped = useMemo(() => {
    const buckets: Record<TrajectoryDateGroup, TrajectoryRecord[]> = {
      Today: [],
      Yesterday: [],
      'This week': [],
      'This month': [],
      Earlier: [],
    };

    for (const t of visibleTrajectories) {
      const g = getDateGroup(t.started_at);
      buckets[g].push(t);
    }

    const order: TrajectoryDateGroup[] = ['Today', 'Yesterday', 'This week', 'This month', 'Earlier'];
    return order
      .filter((g) => buckets[g].length > 0)
      .map((group) => ({ group, trajectories: buckets[group] }));
  }, [visibleTrajectories]);

  return {
    trajectories: visibleTrajectories,
    grouped,
    loading: loading || !currentScope || searchPending,
    error: currentScope ? error : null,
    hasMore: currentScope && Boolean(nextCursor),
    loadMore,
    refresh: () => fetchBatch(null, false),
    searchQuery,
    setSearchQuery,
    agentFilter,
    setAgentFilter,
  };
}
