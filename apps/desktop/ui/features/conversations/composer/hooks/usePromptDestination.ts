import type { ConversationListItem } from '../../../../entities/harness/model/conversation.js';
import type { MarkdownWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { WorkspaceTabNavigationPort } from '../../../workspace/tabs/useWorkspaceTabNavigation.js';
import type { PromptDestinationOptions, PromptTerminalTabOption } from '../model/prompt-destination.js';

export interface UsePromptDestinationOptions {
  activeThreadId: string | null;
  composerOwnerTab: WorkspaceTab | null;
  untitledConversationTitle: string;
  hasMultipleConversations: boolean;
  openDocuments: readonly MarkdownWorkspaceTab[];
  selectedDocumentTabId: string | null;
  visibleDocuments: readonly MarkdownWorkspaceTab[];
  centreWorkspaceTabs: readonly (WorkspaceTab | null | undefined)[];
  workspaceTabs: readonly WorkspaceTab[];
  pinnedTerminalTabId: string | null;
  setPinnedDocumentTabId: (tabId: string | null) => void;
  setPinnedTerminalTabId: (tabId: string | null) => void;
  openSavedConversation: (item: ConversationListItem) => Promise<boolean>;
  createConversation: () => void;
  tabNavigation: WorkspaceTabNavigationPort;
}

/**
 * Builds the one workspace-owned destination value shared by both Composer
 * surfaces. Its navigation dependency is a narrow tab-navigation port so
 * choosing an off-screen target cannot bypass workspace navigation guards.
 */
export function usePromptDestination({
  activeThreadId,
  composerOwnerTab,
  untitledConversationTitle,
  hasMultipleConversations,
  openDocuments,
  selectedDocumentTabId,
  visibleDocuments,
  centreWorkspaceTabs,
  workspaceTabs,
  pinnedTerminalTabId,
  setPinnedDocumentTabId,
  setPinnedTerminalTabId,
  openSavedConversation,
  createConversation,
  tabNavigation,
}: UsePromptDestinationOptions): PromptDestinationOptions | undefined {
  const terminalTabs: PromptTerminalTabOption[] = activeThreadId
    ? workspaceTabs.flatMap((tab) =>
      // A resumed agent session is offered alongside a freshly launched agent:
      // both are an agent waiting on a keyboard in this worktree, and the prompt
      // box reaches them the same way.
      tab.kind === 'terminal'
      && !tab.pausedByArchive
      && tab.threadId === activeThreadId
      && tab.launch.kind !== 'shell'
        ? [{
          tabId: tab.id,
          threadId: tab.threadId,
          slotId: tab.slotId,
          title: tab.title,
          agentId: tab.launch.kind === 'agent' ? tab.launch.agentId : null,
          agentName: tab.launch.kind === 'worker' ? tab.launch.roleName : tab.launch.agentName,
          icon: tab.launch.kind === 'worker' ? 'terminal' : tab.launch.icon,
        }]
        : [],
    )
    : [];
  const selectedTerminalTabId = terminalTabs.some((terminal) => terminal.tabId === pinnedTerminalTabId)
    ? pinnedTerminalTabId
    : null;

  if (!activeThreadId) return undefined;

  return {
    threadId: activeThreadId,
    activeConversationId: composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null,
    activeConversationTitle: composerOwnerTab?.kind === 'chat'
      ? composerOwnerTab.title
      : untitledConversationTitle,
    hasMultipleConversations,
    documents: openDocuments.map((document) => ({ tabId: document.id, title: document.title })),
    selectedDocumentTabId,
    terminalTabs,
    selectedTerminalTabId,
    // Choosing a conversation releases the document too: it may still be open
    // in the other half of a split, and a released pick must not re-claim the
    // prompt the moment the conversation opens.
    onOpenConversation: async (item) => {
      const opened = await openSavedConversation(item);
      if (opened) {
        setPinnedDocumentTabId(null);
        setPinnedTerminalTabId(null);
      }
      return opened;
    },
    onNewConversation: () => {
      setPinnedDocumentTabId(null);
      setPinnedTerminalTabId(null);
      createConversation();
    },
    onSelectConversation: () => {
      setPinnedDocumentTabId(null);
      setPinnedTerminalTabId(null);
    },
    // Revealed before it is aimed at, unless a pane is already showing it -
    // activating a tab that lives in the split pane would shuffle what the
    // main pane is showing, and the person can already see it there.
    onSelectDocument: (tabId) => {
      setPinnedDocumentTabId(tabId);
      setPinnedTerminalTabId(null);
      if (!visibleDocuments.some((document) => document.id === tabId)) {
        tabNavigation.activateWorkspaceTab(tabId);
      }
    },
    // Revealed before it is aimed at, on the same rule as a document: nobody
    // should be typing at an agent they cannot see. A terminal already showing
    // in the split pane is left where it is, since activating it would shuffle
    // what the main pane shows.
    onSelectTerminalTab: (tabId) => {
      setPinnedDocumentTabId(null);
      setPinnedTerminalTabId(tabId);
      if (!centreWorkspaceTabs.some((tab) => tab?.id === tabId)) {
        tabNavigation.activateWorkspaceTab(tabId);
      }
    },
  };
}
