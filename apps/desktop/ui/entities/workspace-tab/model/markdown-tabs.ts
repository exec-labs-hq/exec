import type { FileMetadata } from '../../workspace/model/file-metadata.js';
import { createWorkspaceTabId } from './id.js';
import { activateTab } from './state.js';
import type { WorkspaceTabsState } from './state.js';
import type { MarkdownWorkspaceTab, SavedMarkdownWorkspaceTab } from './types.js';

export function isSavedMarkdownTab(tab: MarkdownWorkspaceTab): tab is SavedMarkdownWorkspaceTab {
  return tab.path !== null && tab.metadata !== null;
}

/**
 * A tab restored from a previous session: it names its file, but the file's
 * content and metadata have not been read yet. It is neither a draft (it has a
 * file) nor saved (nothing is loaded), and must never be treated as a new
 * document, or saving it would try to create the file it already is.
 */
export function isUnloadedMarkdownTab(tab: MarkdownWorkspaceTab): tab is MarkdownWorkspaceTab & { path: string; metadata: null } {
  return tab.path !== null && tab.metadata === null;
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
    id: createWorkspaceTabId('markdown'),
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
    id: createWorkspaceTabId('markdown'),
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
