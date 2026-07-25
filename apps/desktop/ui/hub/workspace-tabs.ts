/** Pure tab-state helpers. The invariant is simple: one active tab always
 * exists, and the tab-strip `+` creates chat tabs only. */
export interface ChatWorkspaceTab {
  id: string;
  kind: 'chat';
  title: string;
  sessionId: string | null;
  threadId: string | null;
}

export interface EditWorkspaceTab {
  id: string;
  kind: 'edit';
  title: string;
  path: string;
  content: string | null;
  savedContent: string | null;
  language: string;
  dirty: boolean;
  readOnly: boolean;
  metadata: import('./workspace-model.js').FileMetadata | null;
  error: string | null;
}

export interface DiffWorkspaceTab {
  id: string;
  kind: 'diff';
  title: string;
  path: string;
  relPath: string;
  worktreePath: string;
  mode: 'diff' | 'edit';
  original: string | null;
  content: string | null;
  savedContent: string | null;
  language: string;
  dirty: boolean;
  error: string | null;
}

export interface TerminalWorkspaceTab {
  id: string;
  kind: 'terminal';
  title: string;
  /** The right-panel terminal instance this panel mirrors. */
  terminalId: number;
}

export type WorkspaceTab =
  | ChatWorkspaceTab
  | EditWorkspaceTab
  | DiffWorkspaceTab
  | TerminalWorkspaceTab;

export interface WorkspaceTabsState {
  tabs: WorkspaceTab[];
  activeId: string;
}

let fallbackId = 0;
function createId(prefix: 'chat' | 'edit' | 'diff' | 'terminal'): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `${prefix}:${crypto.randomUUID()}`;
  fallbackId += 1;
  return `${prefix}:local-${fallbackId}`;
}

export function createUntitledChat(threadId: string | null = null): ChatWorkspaceTab {
  const id = createId('chat');
  return { id, kind: 'chat', title: 'Untitled', sessionId: id, threadId };
}

export function initialWorkspaceTabs(): WorkspaceTabsState {
  const tab = createUntitledChat();
  return { tabs: [tab], activeId: tab.id };
}

export function initialThreadWorkspaceTabs(threadId: string | null): WorkspaceTabsState {
  const tab = createUntitledChat(threadId);
  return { tabs: [tab], activeId: tab.id };
}

export function addChatTab(state: WorkspaceTabsState, threadId: string | null = null): WorkspaceTabsState {
  const tab = createUntitledChat(threadId);
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

export function openStoredChatTab(
  state: WorkspaceTabsState,
  conversation: { id: string; threadId: string; title: string },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab) => tab.kind === 'chat' && tab.sessionId === conversation.id,
  );
  if (existing) return activateTab(state, existing.id);
  const tab: ChatWorkspaceTab = {
    id: conversation.id,
    kind: 'chat',
    title: conversation.title,
    sessionId: conversation.id,
    threadId: conversation.threadId,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/** Open (or focus) a terminal instance as an untitled center panel. */
export function openTerminalTab(
  state: WorkspaceTabsState,
  input: { terminalId: number; title: string },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab) => tab.kind === 'terminal' && tab.terminalId === input.terminalId,
  );
  if (existing) return activateTab(state, existing.id);
  const tab: TerminalWorkspaceTab = {
    id: createId('terminal'),
    kind: 'terminal',
    title: input.title,
    terminalId: input.terminalId,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

export function activateTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  if (id === state.activeId || !state.tabs.some((tab) => tab.id === id)) return state;
  return { ...state, activeId: id };
}

/** File tabs can only enter through the right panel. A path has one edit tab. */
export function openEditTab(
  state: WorkspaceTabsState,
  file: { name: string; path: string },
): WorkspaceTabsState {
  const existing = state.tabs.find((tab) => tab.kind === 'edit' && tab.path === file.path);
  if (existing) return activateTab(state, existing.id);
  const tab: EditWorkspaceTab = {
    id: createId('edit'),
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
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

export function openDiffTab(
  state: WorkspaceTabsState,
  input: { name: string; path: string; relPath: string; worktreePath: string },
): WorkspaceTabsState {
  const existing = state.tabs.find((tab) => tab.kind === 'diff' && tab.path === input.path);
  if (existing) return activateTab(state, existing.id);
  const tab: DiffWorkspaceTab = {
    id: createId('diff'), kind: 'diff', title: input.name, path: input.path,
    relPath: input.relPath, worktreePath: input.worktreePath, mode: 'diff',
    original: null, content: null, savedContent: null, language: 'plaintext',
    dirty: false, error: null,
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

export function closeTab(state: WorkspaceTabsState, id: string): WorkspaceTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) return initialWorkspaceTabs();
  if (id !== state.activeId) return { ...state, tabs };
  const next = tabs[index] ?? tabs[index - 1];
  return { tabs, activeId: next?.id ?? tabs[0]!.id };
}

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

export function bindChatThread(
  state: WorkspaceTabsState,
  tabId: string,
  threadId: string,
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== tabId || tab.kind !== 'chat' || tab.threadId === threadId) return tab;
    changed = true;
    return { ...tab, threadId };
  });
  return changed ? { ...state, tabs } : state;
}
