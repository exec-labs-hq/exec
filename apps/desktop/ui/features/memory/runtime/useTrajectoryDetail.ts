import { useCallback, useEffect, useRef, useState } from 'react';
import { getTrajectory } from '../api/client.js';
import type { TrajectoryEventRecord, TrajectoryRecord } from '../model/types.js';

/** Events per request. A session can hold thousands, so none is ever loaded whole. */
export const TRAJECTORY_EVENT_PAGE_SIZE = 20;

/** One session and its activity, loaded a page at a time. */
export function useTrajectoryDetail(trajectoryId: string) {
  const [trajectory, setTrajectory] = useState<TrajectoryRecord | null>(null);
  const [events, setEvents] = useState<TrajectoryEventRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  // A response for a session the person already left must not overwrite the current one.
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    setTrajectory(null);
    setEvents([]);
    setNextCursor(null);
    setLoading(true);
    setError(null);
    setMoreError(null);
    setLoadingMore(false);
    try {
      const page = await getTrajectory(trajectoryId, { limit: TRAJECTORY_EVENT_PAGE_SIZE });
      if (mine !== request.current) return;
      if (!page.trajectory) throw new Error('Session not found');
      setTrajectory(page.trajectory);
      setEvents(page.events);
      setNextCursor(page.next_cursor ?? null);
    } catch (cause) {
      if (mine !== request.current) return;
      setError(cause instanceof Error ? cause.message : 'Failed to load session');
    } finally {
      if (mine === request.current) setLoading(false);
    }
  }, [trajectoryId]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    const mine = request.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await getTrajectory(trajectoryId, {
        limit: TRAJECTORY_EVENT_PAGE_SIZE,
        cursor: nextCursor,
      });
      if (mine !== request.current) return;
      // Keyset paging does not overlap, but a repeated id must never render twice.
      setEvents((current) => {
        const seen = new Set(current.map((event) => event.id));
        return [...current, ...page.events.filter((event) => !seen.has(event.id))];
      });
      setNextCursor(page.next_cursor ?? null);
    } catch (cause) {
      if (mine !== request.current) return;
      setMoreError(cause instanceof Error ? cause.message : 'Could not load more activity.');
    } finally {
      if (mine === request.current) setLoadingMore(false);
    }
  }, [trajectoryId, nextCursor, loadingMore]);

  /** Reloads the session's own details, such as its judgement, without disturbing the activity list. */
  const refreshTrajectory = useCallback(async () => {
    const mine = request.current;
    try {
      const page = await getTrajectory(trajectoryId, { limit: 1 });
      if (mine === request.current && page.trajectory) setTrajectory(page.trajectory);
    } catch {
      // The page keeps what it already shows; the next visit loads it again.
    }
  }, [trajectoryId]);

  return {
    trajectory,
    events,
    hasMore: nextCursor !== null,
    loading,
    loadingMore,
    error,
    moreError,
    loadMore,
    refreshTrajectory,
  };
}
