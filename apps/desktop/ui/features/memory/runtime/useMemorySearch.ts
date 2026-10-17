import { useCallback, useEffect, useRef, useState } from 'react';
import { searchMemories } from '../api/client.js';
import type { MemorySearchResultItem } from '../model/types.js';

export interface UseMemorySearchOptions {
  activeProjectId?: string | null;
}

export interface UseMemorySearchResult {
  query: string;
  setQuery: (q: string) => void;
  clearQuery: () => void;
  results: MemorySearchResultItem[];
  projectMemories: MemorySearchResultItem[];
  globalMemories: MemorySearchResultItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export function useMemorySearch({ activeProjectId }: UseMemorySearchOptions = {}): UseMemorySearchResult {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MemorySearchResultItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const executeSearch = useCallback(
    async (searchQuery: string) => {
      try {
        setLoading(true);
        setError(null);
        const data = await searchMemories({
          query: searchQuery.trim(),
          project_id: activeProjectId ?? null,
          include_global: true,
          limit: 100,
        });
        setResults(data.results);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Search failed');
      } finally {
        setLoading(false);
      }
    },
    [activeProjectId],
  );

  const clearQuery = useCallback(() => {
    setQuery('');
    void executeSearch('');
  }, [executeSearch]);

  const refresh = useCallback(async () => {
    await executeSearch(query);
  }, [executeSearch, query]);

  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    const trimmed = query.trim();
    // Search starts after two non-whitespace characters or if empty (to list default memories)
    if (trimmed.length === 1) {
      return;
    }

    debounceTimerRef.current = setTimeout(() => {
      void executeSearch(trimmed);
    }, 150);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [query, executeSearch]);

  const projectMemories = results.filter(
    (item) => item.scope === 'project' && (!activeProjectId || item.scope_id === activeProjectId),
  );
  const globalMemories = results.filter((item) => item.scope === 'user_global');

  return {
    query,
    setQuery,
    clearQuery,
    results,
    projectMemories,
    globalMemories,
    loading,
    error,
    refresh,
  };
}
