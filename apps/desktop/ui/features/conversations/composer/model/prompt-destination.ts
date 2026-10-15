/**
 * Where the docked prompt sends a message.
 *
 * The workspace owns this input because its choices are durable conversations
 * and rendered documents, neither of which the Composer can discover itself.
 */
import type { ConversationListItem } from '../../../../entities/harness/model/conversation.js';
import type { CanvasWorkspaceTab, MarkdownWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';

/** One Markdown document the prompt can be aimed at. */
export interface PromptDocumentOption {
  tabId: string;
  title: string;
}

/** An already-open Terminal agent tab the prompt can write to. */
export interface PromptTerminalTabOption {
  tabId: string;
  threadId: string;
  slotId: string;
  title: string;
  /** Null for a resumed agent session that did not originate in the catalog. */
  agentId: string | null;
  agentName: string;
  icon: string;
}

/** Everything the destination picker needs, as one workspace-owned value. */
export interface PromptDestinationOptions {
  threadId: string;
  activeConversationId: string | null;
  activeConversationTitle: string;
  hasMultipleConversations: boolean;
  documents: readonly PromptDocumentOption[];
  selectedDocumentTabId: string | null;
  terminalTabs: readonly PromptTerminalTabOption[];
  selectedTerminalTabId: string | null;
  onOpenConversation: (item: ConversationListItem) => Promise<boolean>;
  onNewConversation: () => void;
  onSelectDocument: (tabId: string) => void;
  onSelectTerminalTab: (tabId: string) => void;
  onSelectConversation: () => void;
}

/** A selector appears only when the workspace has a meaningful alternative. */
export function showsPromptDestinationPicker(
  options: PromptDestinationOptions | undefined,
): options is PromptDestinationOptions {
  return !!options && (
    options.hasMultipleConversations
    || options.documents.length > 0
    || options.terminalTabs.length > 0
  );
}

/** Every open Markdown document in this worktree, preserved in tab order. */
export function openPromptDocuments(
  tabs: readonly WorkspaceTab[],
  threadId: string | null,
): MarkdownWorkspaceTab[] {
  return tabs.filter((tab): tab is MarkdownWorkspaceTab =>
    tab.kind === 'markdown' && tab.threadId === threadId);
}

/** Markdown documents rendered by the centre panes, deduplicated in pane order. */
export function visiblePromptDocuments(
  centreTabs: readonly (WorkspaceTab | null | undefined)[],
): MarkdownWorkspaceTab[] {
  const documents: MarkdownWorkspaceTab[] = [];
  for (const tab of centreTabs) {
    if (tab?.kind === 'markdown' && !documents.some((seen) => seen.id === tab.id)) documents.push(tab);
  }
  return documents;
}

/**
 * An explicit target stays selected while its document remains open.
 * Without a pin the prompt follows the focused document.
 */
export function resolvePromptDocument({
  pinnedTabId,
  documents,
  focusedTab,
}: {
  pinnedTabId: string | null;
  documents: readonly MarkdownWorkspaceTab[];
  focusedTab: WorkspaceTab | null;
}): MarkdownWorkspaceTab | null {
  const pinned = pinnedTabId ? documents.find((document) => document.id === pinnedTabId) : undefined;
  if (pinned) return pinned;
  return documents.find((document) => document.id === focusedTab?.id) ?? null;
}

export function openPromptCanvases(tabs: readonly WorkspaceTab[], threadId: string | null): CanvasWorkspaceTab[] {
  return tabs.filter((tab): tab is CanvasWorkspaceTab => tab.kind === 'canvas' && tab.threadId === threadId);
}

export function resolvePromptCanvas({ pinnedTabId, canvases }: {
  pinnedTabId: string | null; canvases: readonly CanvasWorkspaceTab[];
}): CanvasWorkspaceTab | null {
  return canvases.find((canvas) => canvas.id === pinnedTabId) ?? null;
}
