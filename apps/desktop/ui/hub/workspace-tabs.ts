/**
 * Pure workspace-tab state for the Hub's chat sessions and opened files.
 * Why: tabs exist before the core mints a chat session and files must dedupe by
 * path, so route strings alone cannot model the workspace safely.
 * How it fits: HubApp owns this state; WorkspaceTabs renders it; core session
 * events later bind a minted session id to the pending chat tab.
 */

/** A chat tab may exist before its first message creates a core session. */
export interface ChatWorkspaceTab {
  id: string;
  kind: 'chat';
  title: string;
  sessionId: string | null;
}

/** A read-only opened file, deduplicated by its repository-relative path. */
export interface FileWorkspaceTab {
  id: string;
  kind: 'file';
  title: string;
  path: string;
}

/** Every item allowed in the workspace's dynamic tab strip. */
export type WorkspaceTab = ChatWorkspaceTab | FileWorkspaceTab;

/** Tab collection plus the invariant that `activeId` points at one item. */
export interface WorkspaceTabsState {
  tabs: WorkspaceTab[];
  activeId: string;
}

let fallbackId = 0;

/** Produce a UI identity that is stable before a chat has a core session id. */
function createId(prefix: 'chat' | 'file'): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  fallbackId += 1;
  return `${prefix}:local-${fallbackId}`;
}

/** Create the one honest blank chat used when the workspace has no tabs. */
export function createUntitledChat(): ChatWorkspaceTab {
  return { id: createId('chat'), kind: 'chat', title: 'Untitled', sessionId: null };
}

/** Initial state and last-tab fallback: the workspace is never tabless. */
export function initialWorkspaceTabs(): WorkspaceTabsState {
  const tab = createUntitledChat();
  return { tabs: [tab], activeId: tab.id };
}

/** Append and activate a new blank chat. */
export function addChatTab(state: WorkspaceTabsState): WorkspaceTabsState {
  const tab = createUntitledChat();
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/** Select an existing tab; invalid ids leave state unchanged. */
export function activateTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  if (id === state.activeId || !state.tabs.some((tab) => tab.id === id)) return state;
  return { ...state, activeId: id };
}

/** Open one file per path, activating an existing tab instead of duplicating it. */
export function openFileTab(
  state: WorkspaceTabsState,
  file: { name: string; path: string },
): WorkspaceTabsState {
  const existing = state.tabs.find((tab) => tab.kind === 'file' && tab.path === file.path);
  if (existing) return activateTab(state, existing.id);
  const tab: FileWorkspaceTab = {
    id: createId('file'),
    kind: 'file',
    title: file.name,
    path: file.path,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/**
 * Close a tab without losing selection. Active close prefers its right sibling,
 * then its left; removing the final tab immediately seeds a fresh Untitled.
 */
export function closeTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) return initialWorkspaceTabs();
  if (id !== state.activeId) return { ...state, tabs };
  const next = tabs[index] ?? tabs[index - 1];
  return { tabs, activeId: next?.id ?? tabs[0]!.id };
}

/** Associate the core-minted session id with the specific pending chat. */
export function bindChatSession(
  state: WorkspaceTabsState,
  tabId: string,
  sessionId: string,
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== tabId || tab.kind !== 'chat' || tab.sessionId === sessionId) return tab;
    changed = true;
    return { ...tab, sessionId };
  });
  return changed ? { ...state, tabs } : state;
}
