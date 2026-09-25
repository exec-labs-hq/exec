import {
  useHarnessRecoveryCommands,
  useThreadConversationNavigation,
} from '../../../../features/conversations/public.js';
import { useDelegatedWorkerTabs } from '../../../../features/orchestration/public.js';
import { useOpenReviewFinding, useReviewFindingComposerAction } from '../../../../features/reviews/public.js';
import {
  useBrowserTabCommands,
  useComputerTabCommands,
  useMarkdownTabCommands,
  useOpenUnsavedWorkspaceChange,
  useOpenWorkspaceDiff,
  useOpenWorkspaceFile,
  usePendingSplitFile,
  useWorkspaceDiffTabHydration,
  useWorkspaceFileTabHydration,
  useWorkspaceSplitCommands,
  useWorkspaceTabDismissal,
} from '../../../../features/workspace/public.js';
import {
  useAgentSessionCommands,
  createTerminalSessionId,
  sendTerminalContinuation,
  sendTerminalPrompt,
  useTerminalPromptDelivery,
  type useTerminalTabCommands,
} from '../../../../features/terminal/public.js';
import type { useConsoleConversationCore } from './useConsoleConversationCore.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleWorkspaceCommandsInput {
  conversation: ReturnType<typeof useConsoleConversationCore>;
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  terminal: ReturnType<typeof useTerminalTabCommands>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Composes final workspace, terminal, review, and recovery command ports. */
export function useConsoleWorkspaceCommands({ conversation, root, shell, terminal, workspace }: ConsoleWorkspaceCommandsInput) {
  const terminalDelivery = useTerminalPromptDelivery({
    activeThread: workspace.activeThread,
    navigate: shell.navigate,
    openTerminalAgentTab: terminal.openTerminalAgentTab,
    sendTerminalPrompt,
    workspaceTabs: workspace.workspaceTabs,
  });
  const agentSessions = useAgentSessionCommands({
    activeRepositoryId: workspace.activeRepository?.id ?? null,
    activeThread: workspace.activeThread,
    activeThreadIdRef: workspace.activeThreadIdRef,
    createTerminalSessionId,
    harnessReadyByConversation: root.harnessReadyByConversation,
    openTerminalAgentTab: terminal.openTerminalAgentTab,
    openThreadWorkspace: workspace.openThreadWorkspace,
    sendTerminalContinuation,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabs: workspace.workspaceTabs,
    workspaceTabsByThreadRef: workspace.workspaceTabsByThreadRef,
    workspaceThreads: root.workspace.threads,
  });
  const { createBrowserTab } = useBrowserTabCommands({
    activeThreadId: workspace.activeThreadId,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceRailVisibility: workspace.setWorkspaceRailVisibility,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
    shownSplitTabId: workspace.workspaceSplit?.tabId ?? null,
  });
  useComputerTabCommands({
    activeThreadId: workspace.activeThreadId,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceRailVisibility: workspace.setWorkspaceRailVisibility,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
  });
  const { createMarkdownTab } = useMarkdownTabCommands({
    activeThread: workspace.activeThread,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  const { openThreadConversation } = useThreadConversationNavigation({
    activeThreadId: workspace.activeThreadId,
    activeThreadIdRef: workspace.activeThreadIdRef,
    navigate: shell.navigate,
    openSavedConversation: conversation.openSavedConversation,
    pendingThreadConversationRef: root.pendingWorkerConversationRef,
  });
  useDelegatedWorkerTabs({
    activeThreadId: workspace.activeThreadId,
    orchestrationRunsByThread: root.orchestrationRunsByThread,
    setRestoredConversationSnapshots: root.setRestoredConversationSnapshots,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    warmManagedConversationWhenIdle: conversation.warmManagedConversationWhenIdle,
    workspaceTabsRef: workspace.workspaceTabsRef,
  });
  const { startNewHarnessChat } = useHarnessRecoveryCommands({
    activeThread: workspace.activeThread,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  const { dismissWorkspaceTabs } = useWorkspaceTabDismissal({ workspaceTabs: workspace.workspaceTabs });
  const { moveWorkspaceTabToSplit } = useWorkspaceSplitCommands({
    activeThreadId: workspace.activeThreadId,
    setWorkspaceRailVisibility: workspace.setWorkspaceRailVisibility,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
  });
  const { openWorkspaceFile, resolveWorkspaceFileLink } = useOpenWorkspaceFile({
    activeThread: workspace.activeThread,
    activeThreadIdRef: workspace.activeThreadIdRef,
    setPendingWorkspaceSplitFile: workspace.setPendingWorkspaceSplitFile,
    setRepositoryFlowError: shell.setRepositoryFlowError,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabs: workspace.workspaceTabs,
  });
  usePendingSplitFile({
    moveWorkspaceTabToSplit,
    pendingWorkspaceSplitFile: workspace.pendingWorkspaceSplitFile,
    setPendingWorkspaceSplitFile: workspace.setPendingWorkspaceSplitFile,
    workspaceTabs: workspace.workspaceTabs,
  });
  const { openWorkspaceDiff } = useOpenWorkspaceDiff({
    activeRepository: workspace.activeRepository,
    activeThread: workspace.activeThread,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  useWorkspaceFileTabHydration({
    activeRepository: workspace.activeRepository,
    activeThread: workspace.activeThread,
    setRepositoryFlowError: shell.setRepositoryFlowError,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabs: workspace.workspaceTabs,
  });
  useWorkspaceDiffTabHydration({
    activeRepository: workspace.activeRepository,
    activeThread: workspace.activeThread,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabs: workspace.workspaceTabs,
  });
  const { fixReviewFindingWithAI } = useReviewFindingComposerAction({
    setComposerContext: conversation.setComposerContext,
    setComposerSubmitRequest: conversation.setComposerSubmitRequest,
    setVoiceMode: root.voice.actions.setVoiceMode,
    setWorkspaceComposerFocusRequest: conversation.setWorkspaceComposerFocusRequest,
  });
  const { openWorkspaceReviewFinding } = useOpenReviewFinding({
    activeThread: workspace.activeThread,
    activeThreadIdRef: workspace.activeThreadIdRef,
    reviewFindingRequestId: conversation.reviewFindingRequestId,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  const { openUnsavedWorkspaceChange } = useOpenUnsavedWorkspaceChange({
    activeThread: workspace.activeThread,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });

  return {
    ...agentSessions,
    ...terminalDelivery,
    createBrowserTab,
    createMarkdownTab,
    dismissWorkspaceTabs,
    fixReviewFindingWithAI,
    moveWorkspaceTabToSplit,
    openThreadConversation,
    openUnsavedWorkspaceChange,
    openWorkspaceDiff,
    openWorkspaceFile,
    resolveWorkspaceFileLink,
    openWorkspaceReviewFinding,
    startNewHarnessChat,
  };
}
