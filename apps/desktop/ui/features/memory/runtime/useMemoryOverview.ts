import { useCallback, useEffect, useRef, useState } from 'react';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { useOssProviders } from '../../../platform/oss/useOssProviders.js';
import { fetchMemoryOverview } from '../api/client.js';
import type { MemoryOverview } from '../model/types.js';

export interface UseMemoryOverviewResult {
  overview: MemoryOverview | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  isDegraded: boolean;
}

const NOOP_REFRESH = async (): Promise<void> => {};

export function useMemoryOverview(): UseMemoryOverviewResult {
  const oss = isOssMode();
  const { status: ossStatus } = useOssProviders();
  const enabled = !oss || Boolean(ossStatus?.openrouter.configured);

  const [overview, setOverview] = useState<MemoryOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(() => enabled);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const epochRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      epochRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const epoch = ++epochRef.current;
    try {
      if (mountedRef.current) setError(null);
      const data = await fetchMemoryOverview();
      if (!mountedRef.current || epoch !== epochRef.current) return;
      setOverview(data);
    } catch {
      if (!mountedRef.current || epoch !== epochRef.current) return;
      setError('Failed to load memory overview');
    } finally {
      if (mountedRef.current && epoch === epochRef.current) {
        setLoading(false);
      }
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      epochRef.current += 1;
      setOverview(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    void refresh();
  }, [enabled, refresh]);

  // Bounded poll while synchronization is actively running
  useEffect(() => {
    if (!enabled || !overview?.sync_state?.is_syncing) return;
    const interval = setInterval(() => {
      void refresh();
    }, 2000);
    return () => clearInterval(interval);
  }, [enabled, overview?.sync_state?.is_syncing, refresh]);

  if (!enabled) {
    return {
      overview: null,
      loading: false,
      error: null,
      refresh: NOOP_REFRESH,
      isDegraded: false,
    };
  }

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
