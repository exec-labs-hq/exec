import { createWorkspaceTabId } from './id.js';
import { activateTab } from './state.js';
import type { WorkspaceTabsState } from './state.js';
import type { EditWorkspaceTab } from './types.js';

/** File tabs can only enter through the right panel. A path has one edit tab. */
export function openEditTab(
  state: WorkspaceTabsState,
  file: { name: string; path: string },
): WorkspaceTabsState {
  const existing = state.tabs.find((tab) => tab.kind === 'edit' && tab.path === file.path);
  if (existing) return activateTab(state, existing.id);
  const tab: EditWorkspaceTab = {
    id: createWorkspaceTabId('edit'),
    kind: 'edit',
    title: file.name,
    path: file.path,
    content: null,
    savedContent: null,
    language: 'plaintext',
    dirty: false,
    readOnly: false,
    metadata: null,
    error: null,
    hasErrors: false,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

export function updateEditTab(
  state: WorkspaceTabsState,
  path: string,
  patch: Partial<Omit<EditWorkspaceTab, 'id' | 'kind' | 'path'>>,
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.kind !== 'edit' || tab.path !== path) return tab;
    changed = true;
    return { ...tab, ...patch };
  });
  return changed ? { ...state, tabs } : state;
}
