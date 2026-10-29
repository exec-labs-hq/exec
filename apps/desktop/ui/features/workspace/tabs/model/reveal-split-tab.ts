import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { selectWorkspaceLayout, type WorkspaceSplit } from './selectWorkspaceLayout.js';

/** Showing an existing tab must select it in the pane that already owns it. */
export function revealWorkspaceSplitTab(
  split: WorkspaceSplit | null,
  tabs: WorkspaceTabsState,
  tabId: string,
): WorkspaceSplit | null {
  if (!split || split.tabId === tabId) return split;
  return selectWorkspaceLayout(tabs, split).splitWorkspaceTabs.some((tab) => tab.id === tabId)
    ? { ...split, tabId }
    : split;
}
