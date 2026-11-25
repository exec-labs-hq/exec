import { useCallback, useMemo } from 'react';
import { isEditorSurface } from '../../../../entities/workspace-tab/model/canvas-tabs.js';
import { createUntitledChat } from '../../../../entities/workspace-tab/model/chat-tabs.js';
import { canEmbedEditorChat } from '../../../../entities/workspace-tab/model/editor-chat.js';

import {
  launchableSelectorTerminals,
  type TerminalPromptAgent,
  useTerminalAgentCatalog,
} from '../../../terminal/public.js';
import { useWorkspaceTabNavigation } from '../../../workspace/tabs/public.js';
import { useComposerClearance } from '../hooks/useComposerClearance.js';
import { usePromptDestination } from '../hooks/usePromptDestination.js';
import {
  openPromptDocuments,
  resolvePromptDocument,
  visiblePromptDocuments,
} from '../model/prompt-destination.js';
import {
  isComposerEligibleTabKind,
  resolveWorkspaceComposerOwner,
  workspaceComposerDockInsets,
} from './model/workspace-composer-layout.js';
import { useMultipleConversationTargets } from './useMultipleConversationTargets.js';

export type { WorkspaceComposerDestination, WorkspaceComposerDestinationStatePort,
  WorkspaceComposerDestinationActionsPort } from './model/destination-ports.js';
import type { WorkspaceComposerDestination, WorkspaceComposerDestinationStatePort,
  WorkspaceComposerDestinationActionsPort } from './model/destination-ports.js';
import { useCanvasPromptDestination } from './useCanvasPromptDestination.js';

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
  const canvas = useCanvasPromptDestination(state, actions, centreWorkspaceTabs);
  const visibleWorkspaceDocuments = visiblePromptDocuments(centreWorkspaceTabs);
  // With a terminal agent driving, a Canvas pane is not a composer owner, exactly like the terminal beside it.
  const dockTabs = canvas.terminalDriven ? centreWorkspaceTabs.filter((tab) => tab?.kind !== 'canvas') : centreWorkspaceTabs;
  const dockActive = canvas.terminalDriven && state.activeWorkspaceTab?.kind === 'canvas' ? null : state.activeWorkspaceTab;
  const composerFocusCandidate = isComposerEligibleTabKind(dockActive?.kind)
    ? dockActive
    : dockTabs.find((tab) => isComposerEligibleTabKind(tab?.kind)) ?? null;
  const promptDocument = canvas.promptCanvas ? null : resolvePromptDocument({
    pinnedTabId: state.pinnedDocumentTabId,
    documents: openPromptDocuments(state.workspaceTabs.tabs, state.activeThreadId),
    focusedTab: composerFocusCandidate,
  });
  const composerOwnerTab = resolveWorkspaceComposerOwner(
    dockTabs,
    dockActive,
    promptDocument,
  );
  const { items: terminalAgentCatalog, managed: managedTerminals } = useTerminalAgentCatalog();
  const promptTerminalAgents = useMemo<TerminalPromptAgent[]>(
    () => launchableSelectorTerminals({ items: terminalAgentCatalog, managed: managedTerminals })
      .map((agent) => ({
        id: agent.id,
        name: agent.displayName,
        icon: agent.icon,
        acceptsLaunchPrompt: agent.acceptsLaunchPrompt,
      })),
    [terminalAgentCatalog, managedTerminals],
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
    state.activeTaskConversationId,
  );
  const hasMultipleConversations = useMultipleConversationTargets({
    threadId: state.activeThreadId,
    refreshToken: state.conversationsVersion,
    openChatTabs: state.workspaceTabs.tabs.filter(
      (tab) => tab.kind === 'chat' && tab.threadId === state.activeThreadId && (!tab.delegation || tab.sessionId !== null),
    ).length,
    hasUnsentDraft: composerOwnerTab?.kind === 'chat' && !composerOwnerTab.sessionId,
  });
  const tabNavigation = useWorkspaceTabNavigation({
    setWorkspaceSplit: actions.setWorkspaceSplit,
    setActiveThreadId: actions.setActiveThreadId,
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
    releaseCanvasPin: canvas.releaseCanvasPin,
    openSavedConversation: actions.openSavedConversation,
    createConversation: actions.createConversation,
    tabNavigation,
  });
  const activateWorkspaceTab = useCallback((id: string): void => {
    const tab = state.workspaceTabs.tabs.find((item) => item.id === id);
    if (tab?.kind === 'canvas') {
      canvas.pinCanvas(id);
      if (isEditorSurface(tab) && tab.threadId === state.activeThreadId && !tab.detached && !tab.detachedWindow) {
        const editorVisible = centreWorkspaceTabs.some((visible) => visible?.id === id);
        if (!editorVisible || !centreWorkspaceTabs.some((visible) => canEmbedEditorChat(visible, tab.threadId))) {
          const seed = createUntitledChat(tab.threadId);
          actions.setWorkspaceTabs((current) => {
            const isCompanion = (candidate: (typeof current.tabs)[number]) => canEmbedEditorChat(candidate, tab.threadId);
            const active = current.tabs.find((candidate) => candidate.id === current.activeId && isCompanion(candidate));
            if (active) return current;
            const companion = current.tabs.find(isCompanion);
            return companion ? { ...current, activeId: companion.id } : { tabs: [...current.tabs, seed], activeId: seed.id };
          });
          if (editorVisible) actions.setWorkspaceSplit({ tabId: id, side: 'right', group: 'canvas' });
        }
        return;
      }
    } else if (isComposerEligibleTabKind(tab?.kind)) canvas.releaseCanvasPin();
    tabNavigation.activateWorkspaceTab(id);
  }, [actions.setWorkspaceSplit, actions.setWorkspaceTabs, canvas.pinCanvas, canvas.releaseCanvasPin,
    centreWorkspaceTabs, state.activeThreadId, state.workspaceTabs, tabNavigation.activateWorkspaceTab]);
  const activeFilePath = state.activeWorkspaceTab?.kind === 'edit'
    || state.activeWorkspaceTab?.kind === 'diff'
    || state.activeWorkspaceTab?.kind === 'markdown'
    ? state.activeWorkspaceTab.path ?? undefined
    : undefined;

  return {
    activateWorkspaceTab,
    activeFilePath,
    composerClearance,
    composerDockInsets,
    composerDockRef,
    composerOwnerTab,
    promptDestination,
    promptDocument,
    promptCanvas: canvas.promptCanvas,
    canvasPromptEnabled: !canvas.terminalDriven,
    pinCanvas: canvas.pinCanvas,
    releaseCanvasPin: canvas.releaseCanvasPin,
    isCanvasFocused: state.isCanvasFocused,
    promptTerminalAgents,
  };
}
