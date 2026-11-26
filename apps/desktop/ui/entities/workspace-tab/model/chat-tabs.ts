import { createWorkspaceTabId } from './id.js';
import { activateTab, revealTab } from './state.js';
import type { ChatWorkspaceTab } from './types.js';
import type { ChatTabDismissal, WorkspaceTabsState } from './state.js';

/** Label a chat carries until its first question names it. */
export const UNTITLED_CHAT_TITLE = 'New chat';

/** Budget for a derived chat label. Tabs truncate visually; this keeps the
 * window title and tooltip readable rather than a full paragraph. */
const CHAT_TITLE_MAX = 48;

function stripAttachmentHeaderForTitle(
  text: string,
  pastedText: readonly { text: string }[] = [],
): string {
  const trimmed = text.trim();
  if (/^Attached \d+ files?:/iu.test(trimmed) || /^Attached (?:1 pasted text file|pasted text files):/iu.test(trimmed)) {
    const blankSplit = trimmed.split(/\r?\n\r?\n/u);
    if (blankSplit.length > 1 && blankSplit.slice(1).join(' ').trim()) {
      return blankSplit.slice(1).join(' ').trim();
    }
    const inlineMatch = trimmed.match(/Pasted text\.txt:\s*([\s\S]+)$/iu);
    if (inlineMatch?.[1]?.trim()) {
      return inlineMatch[1].trim();
    }
    const firstPasted = pastedText.find((item) => item.text.trim().length > 0)?.text.trim();
    if (firstPasted) return firstPasted;
    const attachmentLines = (blankSplit[0] ?? '')
      .split(/\r?\n/u)
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !/^pasted[- ]text\.txt$/iu.test(line));
    const firstFile = attachmentLines[0];
    return firstFile ? (firstFile.split(/[/\\]/u).at(-1) ?? firstFile) : '';
  }
  if (!trimmed && pastedText.length > 0) {
    return pastedText.find((item) => item.text.trim().length > 0)?.text.trim() ?? '';
  }
  return text;
}

/**
 * A chat label built from the person's own first question: one line, collapsed
 * whitespace, cut on a word boundary so a shortened label still reads as
 * language. Falls back to the placeholder when there are no words to use.
 */
export function chatTabTitle(
  text: string,
  pastedText: readonly { text: string }[] = [],
): string {
  const source = stripAttachmentHeaderForTitle(text, pastedText);
  const line = source.replace(/\s+/g, ' ').trim();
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
  pastedText: readonly { text: string }[] = [],
): WorkspaceTabsState {
  const title = chatTabTitle(text, pastedText);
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
  const id = createWorkspaceTabId('chat');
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
    planning?: boolean;
  },
): WorkspaceTabsState {
  const tab: ChatWorkspaceTab = {
    ...createUntitledChat(input.threadId),
    sessionId: input.sessionId,
    harnessId: input.harnessId,
    selectedModelId: input.selectedModelId,
    ...(input.planning ? { planning: true } : {}),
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
    delegation?: { workerId: string; roleName: string };
  },
  options: { activate?: boolean } = {},
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab) => tab.kind === 'chat' && tab.sessionId === conversation.id,
  );
  // Opening an existing worker tab reveals it, so a second worker joins the
  // strip instead of replacing the first.
  if (existing) {
    if (options.activate === false) return state;
    const delegated = existing.kind === 'chat' && existing.delegation !== undefined;
    return delegated ? revealTab(state, existing.id) : activateTab(state, existing.id);
  }
  const revealed = options.activate !== false && conversation.delegation !== undefined;
  const tab: ChatWorkspaceTab = {
    id: conversation.id,
    kind: 'chat',
    title: /^Attached \d+ files?:/iu.test(conversation.title.trim())
      ? chatTabTitle(conversation.title)
      : conversation.title,
    sessionId: conversation.id,
    threadId: conversation.threadId,
    harnessId: conversation.harnessId,
    selectedModelId: conversation.selectedModelId,
    ...(conversation.delegation ? { delegation: conversation.delegation } : {}),
    ...(revealed ? { revealed: true } : {}),
  };
  return { tabs: [...state.tabs, tab], activeId: options.activate === false ? state.activeId : tab.id };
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

/** The agent and model a saved conversation was created with. */
export interface ConversationBindingIdentity {
  readonly harnessId: string;
  readonly selectedModelId: string | null;
}

/**
 * A chat bound to a conversation always names that conversation's own agent and
 * model. A tab that disagrees was written wrongly (older builds copied a
 * pending agent or model pick into it), and a send resolved against it would
 * start a new conversation instead of continuing this one. Returns the same
 * state when nothing disagrees.
 */
export function reconcileBoundChatTabs(
  state: WorkspaceTabsState,
  bindings: Readonly<Record<string, { readonly binding: ConversationBindingIdentity } | undefined>>,
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.kind !== 'chat' || !tab.sessionId) return tab;
    const bound = bindings[tab.sessionId]?.binding;
    if (!bound || (tab.harnessId === bound.harnessId && tab.selectedModelId === bound.selectedModelId)) return tab;
    changed = true;
    return { ...tab, harnessId: bound.harnessId, selectedModelId: bound.selectedModelId };
  });
  return changed ? { ...state, tabs } : state;
}
