/**
 * Where the docked prompt box sends what a person types.
 *
 * There is one prompt box, and until now what it did was inferred from which
 * tab happened to be active: a Markdown tab meant "edit this document", and
 * anything else meant "message the conversation". That inference has no answer
 * once the centre is split, because a tab moved into the split pane is
 * deliberately never the active tab - so a document sitting open on half the
 * screen could not be prompted at all.
 *
 * The destination is now chosen instead of inferred. Every open document in the
 * worktree can be chosen, and one rule keeps that comprehensible:
 *
 *   the prompt box is only ever aimed at a document the centre is rendering.
 *
 * Choosing an open document that is not on screen reveals it first, so the two
 * halves of that rule never disagree. Nothing can be written to out of sight -
 * which matters for documents in a way it never did for chats, because a
 * document turn rewrites a file in the worktree.
 *
 * Conversations are unchanged and deliberately not modelled here: they are
 * durable rows in the store, they outlive every tab, and the picker keeps
 * paging them exactly as it did.
 */
import type { ConversationListItem } from '../shared/ipc.js';
import type { MarkdownWorkspaceTab, WorkspaceTab } from './workspace-tabs.js';

/** One Markdown document the prompt box can be aimed at. */
export interface PromptDocumentOption {
  tabId: string;
  title: string;
}

/** An already-open Terminal agent tab the prompt box can write to. */
export interface PromptTerminalTabOption {
  tabId: string;
  threadId: string;
  slotId: string;
  title: string;
  /**
   * The catalog agent running in this terminal, or null for a resumed session.
   *
   * Carried so the composer's agent selector can name the agent a chosen
   * terminal destination belongs to. Without it the two controls describe the
   * same send differently: one names the terminal, the other keeps naming a
   * chat agent the message will never reach.
   *
   * A resumed agent session is a terminal like any other and can be prompted
   * like any other, but it was opened from a ticket rather than from the
   * catalog, so there is no catalog id to report. Null is that fact, not a
   * missing value.
   */
  agentId: string | null;
  agentName: string;
  icon: string;
}

/**
 * Everything the destination picker needs, as one value.
 *
 * Grouped rather than spread across the composers' prop lists because both the
 * chat composer and the document composer show the same control, and the two
 * must not be able to drift into offering different destinations.
 */
export interface PromptDestinationOptions {
  /** The worktree whose conversations and documents these are. */
  threadId: string;
  activeConversationId: string | null;
  activeConversationTitle: string;
  /** Whether this worktree has more than one conversation to choose between. */
  hasMultipleConversations: boolean;
  /** The Markdown documents open in this worktree, in tab order. */
  documents: readonly PromptDocumentOption[];
  /** The chosen document, or null while the destination is a conversation. */
  selectedDocumentTabId: string | null;
  /** Terminal agent tabs open in this worktree, in tab order. */
  terminalTabs: readonly PromptTerminalTabOption[];
  /** The selected Terminal agent tab, if any. */
  selectedTerminalTabId: string | null;
  /** Opens a saved conversation and makes it the destination. */
  onOpenConversation: (item: ConversationListItem) => Promise<boolean>;
  /** Starts a conversation and makes it the destination. */
  onNewConversation: () => void;
  /** Aim at a document, revealing it first when it is not already on screen. */
  onSelectDocument: (tabId: string) => void;
  /** Aim at an open Terminal agent tab. */
  onSelectTerminalTab: (tabId: string) => void;
  /** Aim at the open conversation again, releasing any chosen document. */
  onSelectConversation: () => void;
}

/**
 * Whether the control has a choice worth offering.
 *
 * A visible document always means at least two destinations - the document and
 * a conversation - so it is enough on its own.
 */
export function showsPromptDestinationPicker(
  options: PromptDestinationOptions | undefined,
): options is PromptDestinationOptions {
  return !!options && (
    options.hasMultipleConversations
    || options.documents.length > 0
    || options.terminalTabs.length > 0
  );
}

/**
 * The Markdown documents that can be chosen, in tab order.
 *
 * Every open document in this worktree, not only the one in front of the
 * person: closing the gap between "open" and "choosable" is the point of a
 * destination control. Drafts count - a document that has never been saved
 * becomes a file on its first write, and the turn's flush is a write like any
 * other.
 */
export function openPromptDocuments(
  tabs: readonly WorkspaceTab[],
  threadId: string | null,
): MarkdownWorkspaceTab[] {
  return tabs.filter((tab): tab is MarkdownWorkspaceTab =>
    tab.kind === 'markdown' && tab.threadId === threadId);
}

/**
 * The Markdown documents the centre is rendering, in pane order.
 *
 * Not what the picker lists: what a chosen document must become before the
 * prompt box is aimed at it, since nobody should be unable to see the document
 * an agent is about to rewrite.
 */
export function visiblePromptDocuments(
  centreTabs: readonly (WorkspaceTab | null | undefined)[],
): MarkdownWorkspaceTab[] {
  const documents: MarkdownWorkspaceTab[] = [];
  for (const tab of centreTabs) {
    // One pane can only render one tab, but both panes rendering the same tab
    // would otherwise offer the same document twice.
    if (tab?.kind === 'markdown' && !documents.some((seen) => seen.id === tab.id)) documents.push(tab);
  }
  return documents;
}

/**
 * The document the prompt box is aimed at, or null when it is aimed at a
 * conversation.
 *
 * A pick sticks for exactly as long as what was picked is still on screen -
 * choosing it revealed it, and moving away from it is the person saying they
 * are now working somewhere else. Nothing else needs to clear it: a closed tab,
 * a switched pane, a removed worktree, and a collapsed split all end in the
 * same place, which is the document no longer being rendered.
 *
 * With no pick, the prompt follows the pane a person is working in - the
 * behaviour that existed before a destination could be chosen at all.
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
  // Resolved through the visible set rather than trusted directly, so "the
  // destination is on screen" stays true of this path too.
  return documents.find((document) => document.id === focusedTab?.id) ?? null;
}
