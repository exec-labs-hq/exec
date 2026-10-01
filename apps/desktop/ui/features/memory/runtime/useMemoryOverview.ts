import { useCallback, useEffect, useState } from 'react';
import { fetchMemoryOverview } from '../api/client.js';
import type { MemoryOverview } from '../model/types.js';

export interface UseMemoryOverviewResult {
  overview: MemoryOverview | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  isDegraded: boolean;
}

export function useMemoryOverview(): UseMemoryOverviewResult {
  const [overview, setOverview] = useState<MemoryOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      const data = await fetchMemoryOverview();
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load memory overview');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Bounded poll while synchronization is actively running
  useEffect(() => {
    if (!overview?.sync_state?.is_syncing) return;
    const interval = setInterval(() => {
      void refresh();
    }, 2000);
    return () => clearInterval(interval);
  }, [overview?.sync_state?.is_syncing, refresh]);

  const isDegraded =
    overview?.health === 'degraded' || overview?.health === 'unavailable';

  return {
    overview,
    loading,
    error,
    refresh,
    isDegraded,
  };
}
