import { useCallback, useContext, useEffect, useSyncExternalStore } from 'react';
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
  type ProjectExportActivity,
} from './export-activity-bus.js';
import { StudioWorkspaceContext } from './workspace-context.js';

export type { ProjectExportActivity };
export { clearAllExportActivity };

export function trackProjectExportStart(projectId: string, jobId: string, planHash: string): void {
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
    await studioExportCancel({ job_id: activity.jobId }).catch(() => {});
  }, [activity]);
  const reveal = useCallback(async () => {
    if (!activity) return;
    await studioExportReveal({ job_id: activity.jobId }).catch(() => {});
  }, [activity]);
  const reset = useCallback(() => clearProjectExportActivity(projectId), [projectId]);
  const markSeen = useCallback(() => markProjectExportSeen(projectId), [projectId]);

  return { activity, agentBusy, cancel, reveal, reset, markSeen };
}
