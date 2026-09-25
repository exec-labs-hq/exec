import { useMemo, type Dispatch, type SetStateAction } from 'react';

import type { ConversationListItem } from '../../../../entities/harness/model/conversation.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { MarkdownWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import {
  launchableTerminalAgents,
  type TerminalPromptAgent,
  useTerminalAgentCatalog,
} from '../../../terminal/public.js';
import { type WorkspaceRailVisibility } from '../../../workspace/layout/public.js';
import { useWorkspaceTabNavigation } from '../../../workspace/tabs/public.js';
import { useComposerClearance, type ComposerClearance } from '../hooks/useComposerClearance.js';
import { usePromptDestination } from '../hooks/usePromptDestination.js';
import {
  openPromptDocuments,
  resolvePromptDocument,
  type PromptDestinationOptions,
  visiblePromptDocuments,
} from '../model/prompt-destination.js';
import {
  isComposerEligibleTabKind,
  resolveWorkspaceComposerOwner,
  workspaceComposerDockInsets,
  type WorkspaceComposerDockInsets,
} from './model/workspace-composer-layout.js';
import { useMultipleConversationTargets } from './useMultipleConversationTargets.js';

export interface WorkspaceComposerDestinationStatePort {
  activeTaskConversationId: string | null;
  activeThreadId: string | null;
  activeWorkspaceTab: WorkspaceTab | null;
  conversationsVersion: number;
  hasActiveThread: boolean;
  hasWorkspaceSplit: boolean;
  isLive: boolean;
  physicalLeftWorkspaceTab: WorkspaceTab | null;
  pinnedDocumentTabId: string | null;
  pinnedTerminalTabId: string | null;
  primaryWorkspaceTab: WorkspaceTab | null;
  split: { side: 'left' | 'right' } | null;
  splitWorkspaceTab: WorkspaceTab | null;
  splitContainerWidth: number;
  splitLeftWidth: number | null;
  untitledConversationTitle: string;
  workspaceTabs: WorkspaceTabsState;
}

export interface WorkspaceComposerDestinationActionsPort {
  confirmLeave: () => Promise<boolean>;
  createConversation: () => void;
  openSavedConversation: (item: ConversationListItem) => Promise<boolean>;
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  setPinnedDocumentTabId: (tabId: string | null) => void;
  setPinnedTerminalTabId: (tabId: string | null) => void;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

export interface WorkspaceComposerDestination {
  activateWorkspaceTab: (id: string) => void;
  activeFilePath: string | undefined;
  composerClearance: ComposerClearance;
  composerDockInsets: WorkspaceComposerDockInsets | null;
  composerDockRef: React.RefObject<HTMLDivElement | null>;
  composerOwnerTab: WorkspaceTab | null;
  promptDestination: PromptDestinationOptions | undefined;
  promptDocument: MarkdownWorkspaceTab | null;
  promptTerminalAgents: readonly TerminalPromptAgent[];
}

/**
 * Owns the workspace-facing routing inputs for the one persistent Composer.
 * Root retains tab and pin state, while this hook keeps terminal focus from
 * creating or discarding a second draft-bearing dock.
 */
export function useWorkspaceComposerDestination(
  state: WorkspaceComposerDestinationStatePort,
  actions: WorkspaceComposerDestinationActionsPort,
): WorkspaceComposerDestination {
  const centreWorkspaceTabs = state.hasWorkspaceSplit
    ? state.split?.side === 'left'
      ? [state.splitWorkspaceTab, state.primaryWorkspaceTab]
      : [state.primaryWorkspaceTab, state.splitWorkspaceTab]
    : state.activeWorkspaceTab ? [state.activeWorkspaceTab] : [];
  const visibleWorkspaceDocuments = visiblePromptDocuments(centreWorkspaceTabs);
  const composerFocusCandidate = isComposerEligibleTabKind(state.activeWorkspaceTab?.kind)
    ? state.activeWorkspaceTab
    : centreWorkspaceTabs.find((tab) => isComposerEligibleTabKind(tab?.kind)) ?? null;
  const promptDocument = resolvePromptDocument({
    pinnedTabId: state.pinnedDocumentTabId,
    documents: visibleWorkspaceDocuments,
    focusedTab: composerFocusCandidate,
  });
  const composerOwnerTab = resolveWorkspaceComposerOwner(
    centreWorkspaceTabs,
    state.activeWorkspaceTab,
    promptDocument,
  );
  const { items: terminalAgentCatalog } = useTerminalAgentCatalog();
  const promptTerminalAgents = useMemo<TerminalPromptAgent[]>(
    () => launchableTerminalAgents(terminalAgentCatalog)
      .map((agent) => ({
        id: agent.id,
        name: agent.displayName,
        icon: agent.icon,
        acceptsLaunchPrompt: agent.acceptsLaunchPrompt,
      })),
    [terminalAgentCatalog],
  );
  const composerDockInsets = state.activeTaskConversationId || !state.hasActiveThread
    ? { left: 0, right: 0 }
    : state.activeWorkspaceTab === null
      ? { left: 0, right: 0 }
      : workspaceComposerDockInsets(
        composerOwnerTab?.id ?? null,
        state.hasWorkspaceSplit ? state.physicalLeftWorkspaceTab?.id ?? null : null,
        state.splitContainerWidth,
        state.hasWorkspaceSplit ? state.splitLeftWidth : null,
      );
  const { composerDockRef, composerClearance } = useComposerClearance(
    state.isLive && composerDockInsets !== null,
  );
  const hasMultipleConversations = useMultipleConversationTargets({
    threadId: state.activeThreadId,
    refreshToken: state.conversationsVersion,
    openChatTabs: state.workspaceTabs.tabs.filter(
      (tab) => tab.kind === 'chat' && tab.threadId === state.activeThreadId,
    ).length,
    hasUnsentDraft: composerOwnerTab?.kind === 'chat' && !composerOwnerTab.sessionId,
  });
  const tabNavigation = useWorkspaceTabNavigation({
    activeWorkspaceTab: state.activeWorkspaceTab,
    confirmLeave: actions.confirmLeave,
    setActiveThreadId: actions.setActiveThreadId,
    setWorkspaceRailVisibility: actions.setWorkspaceRailVisibility,
    setWorkspaceTabs: actions.setWorkspaceTabs,
    workspaceTabs: state.workspaceTabs,
  });
  const promptDestination = usePromptDestination({
    activeThreadId: state.activeThreadId,
    composerOwnerTab,
    untitledConversationTitle: state.untitledConversationTitle,
    hasMultipleConversations,
    openDocuments: openPromptDocuments(state.workspaceTabs.tabs, state.activeThreadId),
    selectedDocumentTabId: promptDocument?.id ?? null,
    visibleDocuments: visibleWorkspaceDocuments,
    centreWorkspaceTabs,
    workspaceTabs: state.workspaceTabs.tabs,
    pinnedTerminalTabId: state.pinnedTerminalTabId,
    setPinnedDocumentTabId: actions.setPinnedDocumentTabId,
    setPinnedTerminalTabId: actions.setPinnedTerminalTabId,
    openSavedConversation: actions.openSavedConversation,
    createConversation: actions.createConversation,
    tabNavigation,
  });
  const activeFilePath = state.activeWorkspaceTab?.kind === 'edit'
    || state.activeWorkspaceTab?.kind === 'diff'
    || state.activeWorkspaceTab?.kind === 'markdown'
    ? state.activeWorkspaceTab.path ?? undefined
    : undefined;

  return {
    activateWorkspaceTab: tabNavigation.activateWorkspaceTab,
    activeFilePath,
    composerClearance,
    composerDockInsets,
    composerDockRef,
    composerOwnerTab,
    promptDestination,
    promptDocument,
    promptTerminalAgents,
  };
}
