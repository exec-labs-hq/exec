import { closeTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { RunView } from '../model/contracts.js';

/**
 * Closes worker tabs that never attached to anything and whose worker no longer exists.
 *
 * A placeholder only stands in for a worker that is about to start. When the worker it stood in
 * for is gone from its run (a queued request is replaced by a worker with another id), nothing
 * will ever fill it, and it would keep saying "queued" for good. A tab that attached to a session,
 * or whose worker is still listed, is never touched.
 */
export function pruneOrphanedPlaceholderTabs(state: WorkspaceTabsState, run: RunView): WorkspaceTabsState {
  const workerIds = new Set(run.workers.map((worker) => worker.id));
  return state.tabs
    .filter((tab) => {
      if (tab.kind !== 'chat' && tab.kind !== 'terminal') return false;
      const workerId = tab.delegation?.workerId;
      if (!workerId || tab.threadId !== run.threadId || workerIds.has(workerId)) return false;
      return tab.kind === 'chat' ? !tab.sessionId : tab.launch.kind === 'worker' && !tab.launch.ptyId;
    })
    .reduce((next, tab) => closeTab(next, tab.id), state);
}
