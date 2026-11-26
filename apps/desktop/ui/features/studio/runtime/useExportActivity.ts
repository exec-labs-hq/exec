import { useCallback, useContext, useEffect, useSyncExternalStore } from 'react';
import { showErrorToast } from '../../../components/toast.js';
import {
  studioExportCancel,
  studioExportReveal,
} from '../../../platform/tauri/studio/export.js';
import {
  clearAllExportActivity,
  getProjectExportActivity,
  hasActiveProjectRun,
  reconcileProjectExportStatus,
  resetExportActivityBusForTests,
  retainExportActivityBus,
  setProjectActivity,
  subscribeExportActivity,
  wasExportJobCancelled,
  type ProjectExportActivity,
} from './export-activity-bus.js';
import { StudioWorkspaceContext } from './workspace-context.js';

export type { ProjectExportActivity };
export { clearAllExportActivity };

export function trackProjectExportStart(projectId: string, jobId: string, planHash: string): void {
  if (wasExportJobCancelled(jobId)) return;
  const cur = getProjectExportActivity(projectId);
  if (cur?.jobId === jobId) {
    if (cur.startedPlanHash !== planHash) setProjectActivity(projectId, { ...cur, startedPlanHash: cur.startedPlanHash ?? planHash });
    return;
  }
  setProjectActivity(projectId, {
    jobId,
    projectId,
    state: 'preparing',
    pct: 0,
    startedPlanHash: planHash,
    seen: false,
  });
}

export function clearProjectExportActivity(projectId: string): void {
  setProjectActivity(projectId, null);
}

export function markProjectExportSeen(projectId: string): void {
  const cur = getProjectExportActivity(projectId);
  if (cur && !cur.seen) setProjectActivity(projectId, { ...cur, seen: true });
}

export function resetExportActivityForTests(): void {
  resetExportActivityBusForTests();
}

export function useExportActivity(projectId: string) {
  const workspaceOwner = useContext(StudioWorkspaceContext);
  const hasWorkspaceOwner = Boolean(
    workspaceOwner && typeof workspaceOwner.registerRetirement === 'function',
  );

  useEffect(() => retainExportActivityBus(hasWorkspaceOwner), [hasWorkspaceOwner]);
  useEffect(() => {
    if (projectId) reconcileProjectExportStatus(projectId);
  }, [projectId]);

  const activity = useSyncExternalStore(
    subscribeExportActivity,
    () => getProjectExportActivity(projectId),
    () => null,
  );
  const agentBusy = useSyncExternalStore(
    subscribeExportActivity,
    () => hasActiveProjectRun(projectId),
    () => false,
  );

  const cancel = useCallback(async () => {
    if (!activity) return;
    await studioExportCancel({ job_id: activity.jobId }).catch(() => {
      showErrorToast("Couldn't cancel export. Try again.", 'export:cancel');
    });
  }, [activity]);
  const reveal = useCallback(async () => {
    if (!activity) return;
    await studioExportReveal({ job_id: activity.jobId }).catch(() => {
      showErrorToast("Couldn't show video in Finder. Try again.", 'export:reveal');
    });
  }, [activity]);
  const reset = useCallback(() => clearProjectExportActivity(projectId), [projectId]);
  const markSeen = useCallback(() => markProjectExportSeen(projectId), [projectId]);

  return { activity, agentBusy, cancel, reveal, reset, markSeen };
}
