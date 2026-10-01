import { useCallback, useEffect, useRef, useState } from 'react';
import {
  dismissProcessing,
  getProcessingStatus,
  processTrajectory,
  retryProcessing,
} from '../api/client.js';
import { hasProcessingWork, type ProcessingStatus } from '../model/processing.js';

export interface UseProcessingOptions {
  projectId?: string | null;
  enabled: boolean;
  isOpen: boolean;
}

export interface UseProcessingResult {
  status: ProcessingStatus | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  retry: (jobId?: string | null) => Promise<void>;
  dismiss: (jobId: string) => Promise<void>;
  process: (trajectoryId: string) => Promise<void>;
}

export function useProcessing({ projectId, enabled, isOpen }: UseProcessingOptions): UseProcessingResult {
  const selectedProjectId = projectId ?? null;
  const [status, setStatus] = useState<ProcessingStatus | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [loadedProjectId, setLoadedProjectId] = useState<string | null | undefined>();
  const requestSequence = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const sequence = ++requestSequence.current;
    try {
      setError(null);
      const next = await getProcessingStatus(selectedProjectId);
      if (sequence !== requestSequence.current) return;
      setStatus(next);
      setLoadedProjectId(selectedProjectId);
    } catch (cause) {
      if (sequence !== requestSequence.current) return;
      setStatus(null);
      setLoadedProjectId(selectedProjectId);
      setError(cause instanceof Error ? cause.message : 'Could not load processing status.');
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [enabled, selectedProjectId]);

  useEffect(() => {
    if (!enabled) {
      requestSequence.current += 1;
      setLoading(false);
      return;
    }
    setLoading(true);
    void refresh();
  }, [enabled, refresh]);

  const currentProject = loadedProjectId === selectedProjectId;
  const visibleStatus = currentProject ? status : null;
  const intervalMs = isOpen ? 2_000 : hasProcessingWork(visibleStatus) ? 10_000 : 30_000;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer = window.setTimeout(poll, intervalMs);
    function poll(): void {
      void refresh().finally(() => {
        if (!cancelled) timer = window.setTimeout(poll, intervalMs);
      });
    }
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, intervalMs, refresh]);

  const afterMutation = useCallback(async (operation: () => Promise<void>) => {
    await operation();
    await refresh();
  }, [refresh]);

  return {
    status: visibleStatus,
    loading: enabled && (loading || !currentProject),
    error: currentProject ? error : null,
    refresh,
    retry: (jobId) => afterMutation(() => retryProcessing(jobId)),
    dismiss: (jobId) => afterMutation(() => dismissProcessing(jobId)),
    process: (trajectoryId) => afterMutation(() => processTrajectory(trajectoryId)),
  };
}
