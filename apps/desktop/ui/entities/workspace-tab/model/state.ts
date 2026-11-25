import type {
  ArtifactWorkspaceTab,
  BrowserWorkspaceTab,
  CanvasWorkspaceTab,
  ChatWorkspaceTab,
  ComputerWorkspaceTab,
  DiffWorkspaceTab,
  EditWorkspaceTab,
  MarkdownWorkspaceTab,
  OutputWorkspaceTab,
  PreviewWorkspaceTab,
  TerminalWorkspaceTab,
} from './types.js';

export type WorkspaceTab =
  | ChatWorkspaceTab
  | EditWorkspaceTab
  | DiffWorkspaceTab
  | TerminalWorkspaceTab
  | MarkdownWorkspaceTab
  | OutputWorkspaceTab
  | BrowserWorkspaceTab
  | ComputerWorkspaceTab
  | CanvasWorkspaceTab
  | ArtifactWorkspaceTab
  | PreviewWorkspaceTab;

export interface WorkspaceTabsState {
  tabs: WorkspaceTab[];
  activeId: string;
}

export interface UnsavedWorkspaceChange {
  path: string;
  absolutePath: string;
  title: string;
  tabId: string;
  additions: number;
  deletions: number;
}

export interface ChatTabDismissal {
  detachView: true;
  unbindVoice: true;
  closeHarnessSession: false;
  requiresWorkingConfirmation: false;
}

/** A new worktree has a workspace, but no conversation tab until first send. */
export function emptyWorkspaceTabs(): WorkspaceTabsState {
  return { tabs: [], activeId: '' };
}

export function activateTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  if (id === state.activeId || !state.tabs.some((tab) => tab.id === id)) return state;
  return { ...state, activeId: id };
}

/**
 * Reveal a worker tab in the strip and activate it.
 *
 * Opening a worker is an ordinary open: the tab becomes visible and persists
 * alongside the others, rather than replacing whichever worker was shown last.
 */
export function revealTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  if (!state.tabs.some((tab) => tab.id === id)) return state;
  const tabs = state.tabs.map((tab) =>
    tab.id === id && tab.revealed !== true ? { ...tab, revealed: true } : tab,
  );
  return { ...state, tabs, activeId: id };
}

export function closeTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  // Closing the last tab leaves the workspace empty rather than conjuring an
  // unasked-for conversation. The empty workspace invites the first message.
  if (tabs.length === 0) return emptyWorkspaceTabs();
  if (id !== state.activeId) return { ...state, tabs };
  const next = tabs[index] ?? tabs[index - 1];
  return { tabs, activeId: next?.id ?? tabs[0]!.id };
}

/** A tab title is display-local. Conversation titles are durably renamed by the caller. */
export function renameTab(state: WorkspaceTabsState, id: string, title: string): WorkspaceTabsState {
  const nextTitle = title.trim();
  if (!nextTitle) return state;
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== id || tab.title === nextTitle) return tab;
    changed = true;
    return { ...tab, title: nextTitle };
  });
  return changed ? { ...state, tabs } : state;
}

/** Pinning is a quiet ordering preference, not a durable change to the source. */
export function toggleTabPinned(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  const target = state.tabs.find((tab) => tab.id === id);
  if (!target) return state;
  if (!target.pinned) {
    const unpinnedIndex = state.tabs.filter((tab) => !tab.pinned).indexOf(target);
    const tabs = state.tabs
      .map((tab) => tab.id === id ? { ...tab, pinned: true, unpinnedIndex } : tab)
      .sort((left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)));
    return { ...state, tabs };
  }

  const pinned = state.tabs.filter((tab) => tab.id !== id && tab.pinned);
  const unpinned = state.tabs.filter((tab) => tab.id !== id && !tab.pinned);
  const { pinned: _pinned, unpinnedIndex, ...restored } = target;
  const restoreAt = Math.max(0, Math.min(unpinnedIndex ?? unpinned.length, unpinned.length));
  unpinned.splice(restoreAt, 0, restored);
  return { ...state, tabs: [...pinned, ...unpinned] };
}
