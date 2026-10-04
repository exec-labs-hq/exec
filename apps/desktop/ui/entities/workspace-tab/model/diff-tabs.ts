import { createWorkspaceTabId } from './id.js';
import { activateTab } from './state.js';
import type { WorkspaceTabsState } from './state.js';
import type { DiffWorkspaceTab } from './types.js';

export function openDiffTab(
  state: WorkspaceTabsState,
  input: {
    name: string;
    path: string;
    relPath: string;
    worktreePath: string;
  },
): WorkspaceTabsState {
  const existing = state.tabs.find((tab) => tab.kind === 'diff' && tab.path === input.path);
  if (existing) return activateTab(state, existing.id);
  const tab: DiffWorkspaceTab = {
    id: createWorkspaceTabId('diff'), kind: 'diff', title: input.name, path: input.path,
    relPath: input.relPath, worktreePath: input.worktreePath, mode: 'diff',
    original: null, content: null, savedContent: null, language: 'plaintext',
    dirty: false, error: null, hasErrors: false,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

export function updateDiffTab(
  state: WorkspaceTabsState,
  path: string,
  patch: Partial<Omit<DiffWorkspaceTab, 'id' | 'kind' | 'path'>>,
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.kind !== 'diff' || tab.path !== path) return tab;
    changed = true;
    return { ...tab, ...patch };
  });
  return changed ? { ...state, tabs } : state;
}
