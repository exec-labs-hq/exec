/** Pure tab-state helpers. The invariant is simple: one active tab always
 * exists, and the tab-strip `+` creates chat tabs only. */
export interface ChatWorkspaceTab {
  id: string;
  kind: 'chat';
  title: string;
  sessionId: string | null;
  threadId: string | null;
  /** Every coding chat is a native Harness Host conversation. */
  harnessId: string | null;
  selectedModelId: string | null;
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
  hasErrors: boolean;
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
  hasErrors: boolean;
}

export interface TerminalWorkspaceTab {
  id: string;
  kind: 'terminal';
  title: string;
  /** Stable PTY session id of the originating terminal strip slot. */
  terminalId: string;
  /** Immutable owner of the PTY and its worktree. */
  threadId: string;
  /** Display-only worktree path. Rust derives the actual cwd from threadId. */
  cwd: string;
}

/**
 * A read-only view of transcript content, opened from a tool call.
 *
 * This is deliberately not an `EditWorkspaceTab`. An edit tab is keyed by a
 * filesystem path and carries save and dirty-buffer machinery; tool output has
 * no path and must never reach that code. Its identity is the content block it
 * came from, which is also what keeps repeat clicks from stacking up tabs.
 */
export interface OutputWorkspaceTab {
  id: string;
  kind: 'output';
  title: string;
  /** Stable identity of the source block: one tab per block, forever. */
  blockId: string;
  conversationId: string;
  /** Inline body, already unwrapped. Null when the body must be streamed. */
  body: string | null;
  /** Set when the payload lives in the artifact store rather than inline. */
  artifactId: string | null;
  language: string;
  mediaType: string | null;
  byteCount: number | null;
}

export type WorkspaceTab =
  | ChatWorkspaceTab
  | EditWorkspaceTab
  | DiffWorkspaceTab
  | TerminalWorkspaceTab
  | OutputWorkspaceTab;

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

/** Dismissing a chat tab is a view action, never a conversation lifecycle action. */
export function chatTabDismissal(_tab: ChatWorkspaceTab): ChatTabDismissal {
  return {
    detachView: true,
    unbindVoice: true,
    closeHarnessSession: false,
    requiresWorkingConfirmation: false,
  };
}

let fallbackId = 0;
function createId(prefix: 'chat' | 'edit' | 'diff' | 'terminal' | 'output'): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `${prefix}:${crypto.randomUUID()}`;
  fallbackId += 1;
  return `${prefix}:local-${fallbackId}`;
}

export function createUntitledChat(threadId: string | null = null): ChatWorkspaceTab {
  const id = createId('chat');
  return {
    id,
    kind: 'chat',
    title: 'Untitled',
    sessionId: null,
    threadId,
    harnessId: null,
    selectedModelId: null,
  };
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

/** Start a deliberately fresh harness conversation without carrying over the
 * old native session or transcript. The selected harness and model are kept so
 * recovery needs no repeated picker interaction. */
export function addHarnessDraftChat(
  state: WorkspaceTabsState,
  input: { threadId: string; harnessId: string; selectedModelId: string | null },
): WorkspaceTabsState {
  const tab: ChatWorkspaceTab = {
    ...createUntitledChat(input.threadId),
    harnessId: input.harnessId,
    selectedModelId: input.selectedModelId,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

export function openStoredChatTab(
  state: WorkspaceTabsState,
  conversation: {
    id: string;
    threadId: string;
    title: string;
    harnessId: string;
    selectedModelId: string | null;
  },
  options: { activate?: boolean } = {},
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab) => tab.kind === 'chat' && tab.sessionId === conversation.id,
  );
  if (existing) return options.activate === false ? state : activateTab(state, existing.id);
  const tab: ChatWorkspaceTab = {
    id: conversation.id,
    kind: 'chat',
    title: conversation.title,
    sessionId: conversation.id,
    threadId: conversation.threadId,
    harnessId: conversation.harnessId,
    selectedModelId: conversation.selectedModelId,
  };
  return { tabs: [...state.tabs, tab], activeId: options.activate === false ? state.activeId : tab.id };
}

/** Open (or focus) a terminal instance as an untitled center panel. */
export function openTerminalTab(
  state: WorkspaceTabsState,
  input: { terminalId: string; title: string; threadId: string; cwd: string },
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
    threadId: input.threadId,
    cwd: input.cwd,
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
    hasErrors: false,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/**
 * Open transcript content in the centre pane, the way a file opens.
 *
 * Re-opening the same block focuses the tab that already exists rather than
 * adding another, so a long agent run cannot bury the chat under its own output.
 */
export function openOutputTab(
  state: WorkspaceTabsState,
  input: {
    blockId: string;
    conversationId: string;
    title: string;
    body: string | null;
    artifactId: string | null;
    mediaType: string | null;
    byteCount: number | null;
  },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab) => tab.kind === 'output' && tab.blockId === input.blockId,
  );
  if (existing) return activateTab(state, existing.id);
  const tab: OutputWorkspaceTab = {
    id: createId('output'),
    kind: 'output',
    title: input.title,
    blockId: input.blockId,
    conversationId: input.conversationId,
    body: input.body,
    artifactId: input.artifactId,
    language: input.mediaType === 'application/json' ? 'json' : 'plaintext',
    mediaType: input.mediaType,
    byteCount: input.byteCount,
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

export function bindHarnessChat(
  state: WorkspaceTabsState,
  tabId: string,
  session: { id: string; harnessId: string; modelId: string | null },
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== tabId || tab.kind !== 'chat') return tab;
    changed = true;
    return {
      ...tab,
      sessionId: session.id,
      harnessId: session.harnessId,
      selectedModelId: session.modelId,
    };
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

function splitLines(value: string | null): string[] {
  if (!value) return [];
  const lines = value.split('\n');
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
}

export function countChangedLines(
  before: string | null,
  after: string | null,
): { additions: number; deletions: number } {
  const left = splitLines(before);
  const right = splitLines(after);
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) {
    start += 1;
  }
  let leftEnd = left.length - 1;
  let rightEnd = right.length - 1;
  while (leftEnd >= start && rightEnd >= start && left[leftEnd] === right[rightEnd]) {
    leftEnd -= 1;
    rightEnd -= 1;
  }
  return {
    additions: Math.max(0, rightEnd - start + 1),
    deletions: Math.max(0, leftEnd - start + 1),
  };
}

export function getUnsavedWorkspaceChanges(
  state: WorkspaceTabsState,
  worktreePath: string | null,
): UnsavedWorkspaceChange[] {
  if (!worktreePath) return [];
  const root = worktreePath.replace(/\/+$/, '');
  const seen = new Set<string>();
  const changes: UnsavedWorkspaceChange[] = [];
  for (const tab of state.tabs) {
    if ((tab.kind !== 'edit' && tab.kind !== 'diff') || !tab.dirty) continue;
    if (!tab.path.startsWith(`${root}/`)) continue;
    const path = tab.path.slice(root.length + 1);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const counts = countChangedLines(tab.savedContent, tab.content);
    changes.push({
      path,
      absolutePath: tab.path,
      title: tab.title,
      tabId: tab.id,
      additions: counts.additions,
      deletions: counts.deletions,
    });
  }
  changes.sort((left, right) => left.path.localeCompare(right.path));
  return changes;
}
