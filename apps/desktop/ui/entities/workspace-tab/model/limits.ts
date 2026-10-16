import type { WorkspaceTab, WorkspaceTabsState } from './state.js';

export const MAX_WORKSPACE_TABS = 30;
export const MAX_RETAINED_TERMINALS = 10;

/** Prune excess tabs, protecting active, pinned, dirty, and open agent tabs. */
export function pruneWorkspaceTabs(
  state: WorkspaceTabsState,
  maxTabs: number = MAX_WORKSPACE_TABS,
): WorkspaceTabsState {
  if (state.tabs.length <= maxTabs) return state;
  const excess = state.tabs.length - maxTabs;

  const isProtected = (tab: WorkspaceTab): boolean => {
    if (tab.id === state.activeId) return true;
    if (tab.pinned || tab.kind === 'canvas' || tab.kind === 'artifact') return true;
    if (tab.kind === 'terminal' && tab.launch.kind !== 'shell') return true;
    if (tab.kind === 'edit' && tab.dirty) return true;
    if (tab.kind === 'markdown' && tab.content !== tab.savedContent) return true;
    if (tab.kind === 'diff' && tab.dirty) return true;
    return false;
  };

  const droppableIndices: number[] = [];
  for (let index = 0; index < state.tabs.length; index += 1) {
    const tab = state.tabs[index];
    if (tab && !isProtected(tab)) droppableIndices.push(index);
  }

  const dropIndicesSet = new Set(droppableIndices.slice(0, excess));
  if (dropIndicesSet.size === 0) return state;

  const nextTabs = state.tabs.filter((_, index) => !dropIndicesSet.has(index));
  const activeStillExists = nextTabs.some((tab) => tab.id === state.activeId);
  return {
    tabs: nextTabs,
    activeId: activeStillExists ? state.activeId : (nextTabs[0]?.id ?? ''),
  };
}
