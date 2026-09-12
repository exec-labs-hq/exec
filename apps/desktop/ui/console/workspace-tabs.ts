import type { WorkspaceReviewComment } from '../shared/ipc.js';
import type { FileMetadata } from './workspace-model.js';
import type { WorkspaceReviewFindingGroup } from './review/workspace-review-finding-groups.js';

interface WorkspaceTabBase<Kind extends string> {
  id: string;
  kind: Kind;
  title: string;
  /** A person-pinned tab stays first in its tab group for this workspace session. */
  pinned?: boolean;
  /** Original unpinned position, used only while a tab is pinned. */
  unpinnedIndex?: number;
}

/** Pure tab-state helpers. The invariant is simple: one active tab always
 * exists, and the tab-strip `+` creates chat tabs only. */
export interface ChatWorkspaceTab extends WorkspaceTabBase<'chat'> {
  sessionId: string | null;
  threadId: string | null;
  /** Every coding chat is a native Harness Host conversation. */
  harnessId: string | null;
  selectedModelId: string | null;
}

/**
 * A cloud-backed plan opened inside the repository workspace.
 *
 * The tab owns only stable identity and display chrome. Plan bytes, revisions,
 * comments, reviews, and agent state remain with the mounted Plan surface so a
 * tab snapshot can never become a second source of truth.
 */
export interface PlanWorkspaceTab extends WorkspaceTabBase<'plan'> {
  planId: string;
}

export interface EditWorkspaceTab extends WorkspaceTabBase<'edit'> {
  path: string;
  content: string | null;
  savedContent: string | null;
  language: string;
  dirty: boolean;
  readOnly: boolean;
  metadata: FileMetadata | null;
  error: string | null;
  hasErrors: boolean;
}

export interface DiffWorkspaceTab extends WorkspaceTabBase<'diff'> {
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
  /** Transient review context rendered at a validated source line, never saved content. */
  reviewFinding: ReviewFindingContext | null;
}

/** The durable comment and captured-tree identity behind an open review finding. */
export interface ReviewFindingContext {
  comment: WorkspaceReviewComment;
  /** Present when several reports are shown as one consensus finding. */
  group?: WorkspaceReviewFindingGroup;
  reviewedTreeOid: string;
  /** The best-effort tree read when this finding was opened. */
  currentTreeOid: string | null;
}

function reviewFindingIdentity(finding: ReviewFindingContext): string {
  return finding.group?.id ?? finding.comment.id;
}

/** A source-less review finding gets a detail tab rather than a fabricated file. */
export interface ReviewFindingWorkspaceTab extends WorkspaceTabBase<'review-finding'> {
  finding: ReviewFindingContext;
}

/**
 * What a terminal tab starts.
 *
 * A discriminant, not a label or an executable name. Deciding "is this an
 * agent?" by inspecting a title would make a rename change what gets spawned.
 */
export type TerminalLaunch =
  | { kind: 'shell' }
  | {
      kind: 'agent';
      /** Opaque catalog id. The only launch input the renderer supplies. */
      agentId: string;
      /** Snapshot for display while the tab is open. Never used to launch. */
      agentName: string;
      icon: string;
      /**
       * A first message this agent is started with, where its vendor documents
       * an interactive prompt form. Consumed by the first spawn.
       */
      prompt?: string;
    }
  | {
      kind: 'agent-session';
      /** Opaque, process-local, minted by native code after revalidation. */
      ticketId: string;
      /** Snapshot for display while the tab is open. Never used to launch. */
      agentName: string;
      icon: string;
    };

export interface TerminalWorkspaceTab extends WorkspaceTabBase<'terminal'> {
  /** Stable worktree-local terminal slot. */
  slotId: string;
  /** Immutable owner of the PTY and its worktree. */
  threadId: string;
  /** Display-only worktree path. Rust derives the actual cwd from threadId. */
  cwd: string;
  launch: TerminalLaunch;
}

/**
 * A free-form Markdown draft in the workspace.
 *
 * The file is created before this tab opens, then all saves retain the same
 * native path. Closing a dirty tab still asks before discarding its unsaved
 * in-memory changes.
 */
export interface MarkdownWorkspaceTab extends WorkspaceTabBase<'markdown'> {
  /**
   * The file this canvas edits, or null while it is still a draft.
   *
   * New documents used to be written to disk the moment the menu item was
   * clicked, which left a worktree full of empty `untitled-N.md` files that
   * nobody asked for and everybody had to clean up. A document now exists on
   * disk from its first save, and until then this is null - which is also the
   * one thing every caller has to handle, rather than a path that looks real
   * and points at nothing.
   */
  path: string | null;
  /** Stable owner used by native file creation and rename validation. */
  threadId: string;
  content: string;
  savedContent: string;
  /** Null for the same reason as `path`: there is no file to describe yet. */
  metadata: FileMetadata | null;
}

/** A Markdown tab that exists on disk, which is what most callers need. */
export type SavedMarkdownWorkspaceTab = MarkdownWorkspaceTab & {
  path: string;
  metadata: FileMetadata;
};

export function isSavedMarkdownTab(tab: MarkdownWorkspaceTab): tab is SavedMarkdownWorkspaceTab {
  return tab.path !== null && tab.metadata !== null;
}

/**
 * A read-only view of transcript content, opened from a tool call.
 *
 * This is deliberately not an `EditWorkspaceTab`. An edit tab is keyed by a
 * filesystem path and carries save and dirty-buffer machinery; tool output has
 * no path and must never reach that code. Its identity is the content block it
 * came from, which is also what keeps repeat clicks from stacking up tabs.
 */
export interface OutputWorkspaceTab extends WorkspaceTabBase<'output'> {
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
  | PlanWorkspaceTab
  | EditWorkspaceTab
  | DiffWorkspaceTab
  | ReviewFindingWorkspaceTab
  | TerminalWorkspaceTab
  | MarkdownWorkspaceTab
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
function createId(prefix: 'chat' | 'plan' | 'edit' | 'diff' | 'review-finding' | 'terminal' | 'markdown' | 'output'): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `${prefix}:${crypto.randomUUID()}`;
  fallbackId += 1;
  return `${prefix}:local-${fallbackId}`;
}

/** Label a chat carries until its first question names it. */
export const UNTITLED_CHAT_TITLE = 'New chat';

/** Budget for a derived chat label. Tabs truncate visually; this keeps the
 * window title and tooltip readable rather than a full paragraph. */
const CHAT_TITLE_MAX = 48;

/**
 * A chat label built from the person's own first question: one line, collapsed
 * whitespace, cut on a word boundary so a shortened label still reads as
 * language. Falls back to the placeholder when there are no words to use.
 */
export function chatTabTitle(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return UNTITLED_CHAT_TITLE;
  if (line.length <= CHAT_TITLE_MAX) return line;
  const clipped = line.slice(0, CHAT_TITLE_MAX);
  const lastSpace = clipped.lastIndexOf(' ');
  // Only honour a word boundary that keeps most of the budget, so a single
  // very long token still truncates instead of collapsing to one short word.
  const head = lastSpace >= CHAT_TITLE_MAX / 2 ? clipped.slice(0, lastSpace) : clipped;
  return `${head.trimEnd()}…`;
}

/**
 * Name a chat after the first question sent to it.
 *
 * Only a still-unnamed chat is renamed, so later turns never relabel a tab the
 * person has already learned to recognise, and a replayed or retried send
 * cannot change it either.
 */
export function nameChatFromFirstMessage(
  state: WorkspaceTabsState,
  sessionId: string,
  text: string,
): WorkspaceTabsState {
  const title = chatTabTitle(text);
  if (title === UNTITLED_CHAT_TITLE) return state;
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.kind !== 'chat'
      || tab.sessionId !== sessionId
      || tab.title !== UNTITLED_CHAT_TITLE) return tab;
    changed = true;
    return { ...tab, title };
  });
  return changed ? { ...state, tabs } : state;
}

export function createUntitledChat(threadId: string | null = null): ChatWorkspaceTab {
  const id = createId('chat');
  return {
    id,
    kind: 'chat',
    title: UNTITLED_CHAT_TITLE,
    sessionId: null,
    threadId,
    harnessId: null,
    selectedModelId: null,
  };
}

/** A new worktree has a workspace, but no conversation tab until first send. */
export function emptyWorkspaceTabs(): WorkspaceTabsState {
  return { tabs: [], activeId: '' };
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

/**
 * Surface an already-created coding session without mutating an older chat.
 *
 * Re-entering a worktree must preserve its complete tab layout. In particular,
 * binding a new session to the current tab would otherwise replace an older
 * conversation whenever it happened to be the active tab.
 */
export function addBoundHarnessChat(
  state: WorkspaceTabsState,
  input: {
    threadId: string;
    sessionId: string;
    harnessId: string;
    selectedModelId: string | null;
  },
): WorkspaceTabsState {
  const tab: ChatWorkspaceTab = {
    ...createUntitledChat(input.threadId),
    sessionId: input.sessionId,
    harnessId: input.harnessId,
    selectedModelId: input.selectedModelId,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/** Open or focus one plan. A plan id has exactly one tab in a workspace. */
export function openPlanTab(
  state: WorkspaceTabsState,
  input: { planId: string; title: string },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab): tab is PlanWorkspaceTab => tab.kind === 'plan' && tab.planId === input.planId,
  );
  if (existing) {
    const title = input.title.trim() || existing.title;
    const tabs = title === existing.title
      ? state.tabs
      : state.tabs.map((tab) => tab.id === existing.id ? { ...tab, title } : tab);
    return { tabs, activeId: existing.id };
  }
  const tab: PlanWorkspaceTab = {
    id: createId('plan'),
    kind: 'plan',
    planId: input.planId,
    title: input.title.trim() || 'Untitled plan',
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

/** Open (or focus) a terminal instance as a center panel. */
export function openTerminalTab(
  state: WorkspaceTabsState,
  input: {
    slotId: string;
    title: string;
    threadId: string;
    cwd: string;
    launch?: TerminalLaunch;
  },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab) => tab.kind === 'terminal' && tab.threadId === input.threadId && tab.slotId === input.slotId,
  );
  if (existing) return activateTab(state, existing.id);
  const tab: TerminalWorkspaceTab = {
    id: createId('terminal'),
    kind: 'terminal',
    title: input.title,
    slotId: input.slotId,
    threadId: input.threadId,
    cwd: input.cwd,
    launch: input.launch ?? { kind: 'shell' },
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/**
 * A title that tells two tabs of the same agent apart.
 *
 * Three tabs of the same agent are otherwise indistinguishable in the tab strip.
 * Numbering counts what is currently open, so closing the second tab leaves the
 * third numbered 3: renumbering live tabs would rename a terminal
 * somebody is looking at, which is worse than a gap in the sequence.
 */
export function nextTerminalAgentTitle(
  state: WorkspaceTabsState,
  agentName: string,
): string {
  const taken = new Set(
    state.tabs
      .filter((tab): tab is TerminalWorkspaceTab => tab.kind === 'terminal')
      .filter((tab) => tab.launch.kind === 'agent' && tab.launch.agentName === agentName)
      .map((tab) => tab.title),
  );
  if (!taken.has(agentName)) return agentName;
  for (let index = 2; ; index += 1) {
    const candidate = `${agentName} ${index}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Start a new Markdown document. Nothing is written until it is saved.
 *
 * The name is a proposal, unique among the drafts already open so two new
 * documents are told apart before either exists. Native decides the real name
 * at save time, and refuses a collision then.
 */
export function openDraftMarkdownTab(
  state: WorkspaceTabsState,
  threadId: string,
): WorkspaceTabsState {
  const taken = new Set(state.tabs
    .filter((tab): tab is MarkdownWorkspaceTab => tab.kind === 'markdown')
    .map((tab) => tab.title));
  let name = 'untitled.md';
  for (let index = 2; taken.has(name); index += 1) name = `untitled-${index}.md`;
  const tab: MarkdownWorkspaceTab = {
    id: createId('markdown'),
    kind: 'markdown',
    title: name,
    path: null,
    threadId,
    content: '',
    savedContent: '',
    metadata: null,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/** Open a Markdown file that already exists in the active workspace. */
export function openMarkdownTab(
  state: WorkspaceTabsState,
  input: {
    path: string;
    threadId: string;
    name: string;
    content: string;
    metadata: FileMetadata;
  },
): WorkspaceTabsState {
  const existing = state.tabs.find((tab) => tab.kind === 'markdown' && tab.path === input.path);
  if (existing) return activateTab(state, existing.id);
  const tab: MarkdownWorkspaceTab = {
    id: createId('markdown'),
    kind: 'markdown',
    title: input.name,
    path: input.path,
    threadId: input.threadId,
    content: input.content,
    savedContent: input.content,
    metadata: input.metadata,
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
    id: createId('diff'), kind: 'diff', title: input.name, path: input.path,
    relPath: input.relPath, worktreePath: input.worktreePath, mode: 'diff',
    original: null, content: null, savedContent: null, language: 'plaintext',
    dirty: false, error: null, hasErrors: false,
    reviewFinding: input.reviewFinding ?? null,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/**
 * Open a detail-only finding once. Findings without a path never masquerade as
 * a file, and re-opening one refreshes its current-tree staleness projection.
 */
export function openReviewFindingTab(
  state: WorkspaceTabsState,
  input: { title: string; finding: ReviewFindingContext },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab) => tab.kind === 'review-finding' && reviewFindingIdentity(tab.finding) === reviewFindingIdentity(input.finding),
  );
  if (existing) {
    return {
      tabs: state.tabs.map((tab) => tab.id === existing.id ? { ...tab, finding: input.finding } : tab),
      activeId: existing.id,
    };
  }
  const tab: ReviewFindingWorkspaceTab = {
    id: createId('review-finding'),
    kind: 'review-finding',
    title: input.title,
    finding: input.finding,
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

/** Update one tab-local Markdown draft by its stable workspace identity. */
export function updateMarkdownTab(
  state: WorkspaceTabsState,
  tabId: string,
  patch: Partial<Omit<MarkdownWorkspaceTab, 'id' | 'kind'>>,
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.kind !== 'markdown' || tab.id !== tabId) return tab;
    changed = true;
    return { ...tab, ...patch };
  });
  return changed ? { ...state, tabs } : state;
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
    if (tab.id !== id || tab.kind === 'plan' || tab.title === nextTitle) return tab;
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

/** Repoint every live file tab after a Markdown document receives a new path. */
export function reconcileRenamedWorkspacePath(
  state: WorkspaceTabsState,
  fromPath: string,
  metadata: FileMetadata,
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.kind !== 'edit' && tab.kind !== 'diff' && tab.kind !== 'markdown') return tab;
    if (tab.path !== fromPath) return tab;
    if (tab.kind === 'diff') {
      if (tab.reviewFinding) return tab;
      changed = true;
      const suffix = metadata.path.startsWith(`${tab.worktreePath}/`)
        ? metadata.path.slice(tab.worktreePath.length + 1)
        : tab.relPath;
      return { ...tab, path: metadata.path, relPath: suffix, title: metadata.name };
    }
    changed = true;
    return { ...tab, path: metadata.path, title: metadata.name, metadata };
  });
  return changed ? { ...state, tabs } : state;
}

function isWorkspaceEntryPath(path: string | null, entryPath: string): path is string {
  return path !== null && (path === entryPath || path.startsWith(`${entryPath}/`));
}

function rebasedWorkspacePath(path: string, fromPath: string, toPath: string): string {
  return path === fromPath ? toPath : `${toPath}${path.slice(fromPath.length)}`;
}

/** Repoint every mutable editor whose file moves with a renamed folder or file. */
export function reconcileRenamedWorkspaceEntry(
  state: WorkspaceTabsState,
  fromPath: string,
  entry: { path: string; name: string },
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if ((tab.kind !== 'edit' && tab.kind !== 'diff' && tab.kind !== 'markdown')
      || (tab.kind === 'diff' && tab.reviewFinding)
      || !isWorkspaceEntryPath(tab.path, fromPath)) return tab;
    const path = rebasedWorkspacePath(tab.path, fromPath, entry.path);
    const name = path.split('/').at(-1) ?? tab.title;
    changed = true;
    if (tab.kind === 'diff') {
      const relPath = path.startsWith(`${tab.worktreePath}/`)
        ? path.slice(tab.worktreePath.length + 1)
        : tab.relPath;
      return { ...tab, path, relPath, title: name };
    }
    const metadata = tab.metadata && { ...tab.metadata, path, name };
    return { ...tab, path, title: name, metadata };
  });
  return changed ? { ...state, tabs } : state;
}

/** Close mutable editors whose backing file was moved to Trash. */
export function removeWorkspaceEntryTabs(
  state: WorkspaceTabsState,
  entryPath: string,
): WorkspaceTabsState {
  const tabs = state.tabs.filter((tab) => {
    if ((tab.kind !== 'edit' && tab.kind !== 'diff' && tab.kind !== 'markdown')
      || (tab.kind === 'diff' && tab.reviewFinding)) return true;
    return !isWorkspaceEntryPath(tab.path, entryPath);
  });
  if (tabs.length === state.tabs.length) return state;
  if (tabs.length === 0) return emptyWorkspaceTabs();
  const activeId = tabs.some((tab) => tab.id === state.activeId) ? state.activeId : tabs[0]!.id;
  return { tabs, activeId };
}

/** Count mutable, unsaved editor buffers covered by a file or folder action. */
export function unsavedWorkspaceEntryTabCount(state: WorkspaceTabsState, entryPath: string): number {
  return state.tabs.filter((tab) => {
    if (!isWorkspaceEntryPath(tab.kind === 'markdown' ? tab.path : ('path' in tab ? tab.path : null), entryPath)) return false;
    if (tab.kind === 'markdown') return tab.content !== tab.savedContent;
    return (tab.kind === 'edit' || tab.kind === 'diff') && tab.dirty;
  }).length;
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
    if (tab.kind !== 'edit' && tab.kind !== 'diff' && tab.kind !== 'markdown') continue;
    const dirty = tab.kind === 'markdown' ? tab.content !== tab.savedContent : tab.dirty;
    if (!dirty) continue;
    // A draft has no path, so it is not an unsaved change to a file in the
    // worktree - it is a document that does not exist there at all.
    if (!tab.path?.startsWith(`${root}/`)) continue;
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
