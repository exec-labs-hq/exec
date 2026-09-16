import { createWorkspaceTabId } from './id.js';
import { reviewFindingIdentity } from './review-finding-tabs.js';
import { activateTab } from './state.js';
import type { WorkspaceTabsState } from './state.js';
import type { DiffWorkspaceTab, ReviewFindingContext } from './types.js';

export function openDiffTab(
  state: WorkspaceTabsState,
  input: {
    name: string;
    path: string;
    relPath: string;
    worktreePath: string;
    reviewFinding?: ReviewFindingContext | null;
  },
): WorkspaceTabsState {
  const existing = state.tabs.find((tab) => tab.kind === 'diff'
    && tab.path === input.path
    && (input.reviewFinding
      ? tab.reviewFinding !== null && reviewFindingIdentity(tab.reviewFinding) === reviewFindingIdentity(input.reviewFinding)
      : tab.reviewFinding === null));
  if (existing) return activateTab(state, existing.id);
  const tab: DiffWorkspaceTab = {
    id: createWorkspaceTabId('diff'), kind: 'diff', title: input.name, path: input.path,
    relPath: input.relPath, worktreePath: input.worktreePath, mode: 'diff',
    original: null, content: null, savedContent: null, language: 'plaintext',
    dirty: false, error: null, hasErrors: false,
    reviewFinding: input.reviewFinding ?? null,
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
    // Ordinary file refreshes are always about the live worktree. A review
    // snapshot can share the same path but must never absorb that newer text.
    if (tab.kind !== 'diff' || tab.path !== path || tab.reviewFinding !== null) return tab;
    changed = true;
    return { ...tab, ...patch };
  });
  return changed ? { ...state, tabs } : state;
}

/** Update one diff by tab identity when several review snapshots share a path. */
export function updateDiffTabById(
  state: WorkspaceTabsState,
  tabId: string,
  patch: Partial<Omit<DiffWorkspaceTab, 'id' | 'kind' | 'path'>>,
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.kind !== 'diff' || tab.id !== tabId) return tab;
    changed = true;
    return { ...tab, ...patch };
  });
  return changed ? { ...state, tabs } : state;
}
