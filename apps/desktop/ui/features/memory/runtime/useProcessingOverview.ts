import { useCallback, useEffect, useRef, useState } from 'react';
import { getProcessingStatus, processTrajectory, retryIndexJob, skipTrajectory } from '../api/client.js';
import { isProcessingBusy, type ProcessingStatus } from '../model/processing.js';
import { useActionRunner } from './useActionRunner.js';
import { usePoll } from './usePoll.js';

const BUSY_POLL_MS = 2_000;
const IDLE_POLL_MS = 10_000;

interface Loaded {
  projectId: string | null;
  status: ProcessingStatus;
}

/** Everything the Processing screen shows for one project, kept current while it is open. */
export function useProcessingOverview(projectId: string | null) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const currentProject = useRef(projectId);
  currentProject.current = projectId;
  const actions = useActionRunner();
  // An answer for another project must never show under this one.
  const status = loaded?.projectId === projectId ? loaded.status : null;

  const load = useCallback(async (signal: AbortSignal) => {
    const next = await getProcessingStatus(projectId);
    if (signal.aborted || currentProject.current !== projectId) return;
    setLoaded({ projectId, status: next });
    setFailed(false);
  }, [projectId]);

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [load]);

  usePoll(load, isProcessingBusy(status) ? BUSY_POLL_MS : IDLE_POLL_MS);

  const refresh = useCallback(() => load(new AbortController().signal).catch(() => setFailed(true)), [load]);
  const act = useCallback(async (id: string, operation: () => Promise<unknown>, failure: string) => {
    if (await actions.run(id, operation, failure)) await refresh();
  }, [actions.run, refresh]);

  return {
    status,
    loading: status === null && !failed,
    failed: status === null && failed,
    refresh,
    process: useCallback((id: string) => act(id, () => processTrajectory(id), "Couldn't start processing. Please try again."), [act]),
    skip: useCallback((id: string) => act(id, () => skipTrajectory(id), "Couldn't skip this chat. Please try again."), [act]),
    retryIndex: useCallback((id: string) => act(id, () => retryIndexJob(id), "Couldn't retry. Please try again."), [act]),
    pendingId: actions.pendingId,
    error: actions.error,
    clearError: actions.clearError,
  };
}
