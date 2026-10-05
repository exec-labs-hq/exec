import type { WorkspaceTabsState } from './state.js';

/** Keep durable tab identities while preventing a new agent process on restore. */
export function archiveWorkspaceTabs(state: WorkspaceTabsState): WorkspaceTabsState {
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.kind === 'terminal' && tab.launch.kind !== 'shell'
        ? { ...tab, pausedByArchive: true }
        : tab,
    ),
  };
}
