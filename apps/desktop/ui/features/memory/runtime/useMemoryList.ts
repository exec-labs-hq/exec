import { useCallback, useEffect, useRef, useState } from 'react';
import { listMemories } from '../api/client.js';
import type { MemoryListCounts, MemoryListStatus, MemoryRecord } from '../model/types.js';

export interface UseMemoryListOptions {
  activeProjectId?: string | null;
}

export function useMemoryList({ activeProjectId }: UseMemoryListOptions = {}) {
  const projectId = activeProjectId ?? null;
  const [status, setStatus] = useState<MemoryListStatus>('active');
  const [query, setQuery] = useState('');
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [counts, setCounts] = useState<MemoryListCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedProjectId, setLoadedProjectId] = useState<string | null | undefined>();
  const [loadedStatus, setLoadedStatus] = useState<MemoryListStatus | null>(null);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSequence = useRef(0);

  const refresh = useCallback(async () => {
    const sequence = ++requestSequence.current;
    try {
      setLoading(true);
      setLoadingMore(false);
      setError(null);
      const page = await listMemories({
        status: status === 'all' ? undefined : status,
        query: query.trim() || null,
        project_id: projectId,
        limit: 100,
      });
      if (sequence !== requestSequence.current) return;
      setMemories(page.memories);
      setCounts(page.counts);
      setNextCursor(page.next_cursor ?? null);
      setLoadedProjectId(projectId);
      setLoadedStatus(status);
      setLoadedQuery(query.trim());
    } catch (cause) {
      if (sequence !== requestSequence.current) return;
      setMemories([]);
      setCounts(null);
      setNextCursor(null);
      setLoadedProjectId(projectId);
      setLoadedStatus(status);
      setLoadedQuery(query.trim());
      setError(cause instanceof Error ? cause.message : 'Memory is unavailable right now.');
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [projectId, query, status]);

  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => void refresh(), query ? 150 : 0);
    return () => {
      if (debounce.current) clearTimeout(debounce.current);
    };
  }, [query, refresh]);

  const currentScope = loadedProjectId === projectId && loadedStatus === status && loadedQuery === query.trim();
  const loadMore = useCallback(async () => {
    if (!currentScope || !nextCursor || loading || loadingMore) return;
    const sequence = ++requestSequence.current;
    try {
      setLoadingMore(true);
      setError(null);
      const page = await listMemories({
        status: status === 'all' ? undefined : status,
        query: query.trim() || null,
        project_id: projectId,
        limit: 100,
        cursor: nextCursor,
      });
      if (sequence !== requestSequence.current) return;
      setMemories((current) => [...current, ...page.memories]);
      setCounts(page.counts);
      setNextCursor(page.next_cursor ?? null);
    } catch (cause) {
      if (sequence === requestSequence.current) {
        setError(cause instanceof Error ? cause.message : 'Memory is unavailable right now.');
      }
    } finally {
      if (sequence === requestSequence.current) setLoadingMore(false);
    }
  }, [currentScope, loading, loadingMore, nextCursor, projectId, query, status]);

  return {
    status, setStatus, query, setQuery,
    memories: currentScope ? memories : [],
    counts: currentScope ? counts : null,
    loading: loading || !currentScope,
    error: currentScope ? error : null,
    hasMore: currentScope && Boolean(nextCursor),
    loadingMore,
    loadMore,
    refresh,
  };
}
