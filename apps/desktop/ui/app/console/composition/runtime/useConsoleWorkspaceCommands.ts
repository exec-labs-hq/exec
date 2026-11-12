import {
  useHarnessRecoveryCommands,
  useThreadConversationNavigation,
} from '../../../../features/conversations/public.js';
import { useCanvasTabCommands } from '../../../../features/studio/public.js';
import { useArtifactTabCommands } from '../../../../features/artifacts/public.js';
import { useKeptLesson } from '../../../../features/teaching/public.js';
import { useDelegatedWorkerTabs } from '../../../../features/orchestration/public.js';
import {
  useBrowserTabCommands,
  useComputerTabCommands,
  useMarkdownTabCommands,
  useOpenUnsavedWorkspaceChange,
  useOpenWorkspaceDiff,
  useOpenWorkspaceFile,
  usePendingSplitFile,
  useWorkspaceSplitCommands,
  useWorkspaceTabDismissal,
} from '../../../../features/workspace/public.js';
import {
  useAgentSessionCommands,
  createTerminalSessionId,
  sendTerminalPrompt,
  useTerminalPromptDelivery,
  useTerminalAgentCatalog,
  type useTerminalTabCommands,
} from '../../../../features/terminal/public.js';
import { useConsoleWorkspaceHydration } from './useConsoleWorkspaceHydration.js';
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
  const { items: terminalAgents } = useTerminalAgentCatalog();
  const terminalDelivery = useTerminalPromptDelivery({
    activeThread: workspace.activeThread,
    threads: root.workspace.threads,
    navigate: shell.navigate,
    openTerminalAgentTab: terminal.openTerminalAgentTab,
    openFreshTerminalAgentTab: terminal.openFreshTerminalAgentTab,
    stageFreshTerminalAgentTab: terminal.stageFreshTerminalAgentTab,
    sendTerminalPrompt,
    workspaceTabs: workspace.workspaceTabs,
  });
  const agentSessions = useAgentSessionCommands({
    recordThreadUse: shell.recordThreadUse,
    captureExplicitThreadAction: shell.captureExplicitThreadAction,
    activeRepositoryId: workspace.activeRepository?.id ?? null,
    activeThread: workspace.activeThread,
    activeThreadIdRef: workspace.activeThreadIdRef,
    createTerminalSessionId,
    harnessReadyByConversation: root.harnessReadyByConversation,
    terminalAgents,
    prefillTerminalAgentPrompt: terminalDelivery.prefillTerminalAgentPrompt,
    openThreadWorkspace: workspace.openThreadWorkspace,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabs: workspace.workspaceTabs,
    workspaceTabsByThreadRef: workspace.workspaceTabsByThreadRef,
    workspaceThreads: root.workspace.threads,
  });
  const { createBrowserTab, openBrowserUrl } = useBrowserTabCommands({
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
  const canvas = useCanvasTabCommands({
    activeThreadId: workspace.activeThreadId,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceRailVisibility: workspace.setWorkspaceRailVisibility,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
    pinCanvas: conversation.pinCanvas,
    releaseCanvasPin: conversation.releaseCanvasPin,
    onError: shell.setRepositoryFlowError,
  });
  const artifacts = useArtifactTabCommands({
    accountId: root.currentUser?.id ?? null,
    activeThreadId: workspace.activeThreadId,
    activeThreadIdRef: workspace.activeThreadIdRef,
    updateWorkspaceTabsForThread: workspace.updateWorkspaceTabsForThread,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceRailVisibility: workspace.setWorkspaceRailVisibility,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
    onError: shell.setRepositoryFlowError,
  });
  // A lesson the chat on screen taught opens in its own tab beside it, as it does in a Task.
  const lessonChatId = conversation.composerOwnerTab?.kind === 'chat' ? conversation.composerOwnerTab.sessionId : null;
  useKeptLesson(lessonChatId, (lesson) => { void artifacts.openArtifactTab(lesson.slug, lesson.artifactId, lesson.draft); });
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
  useConsoleWorkspaceHydration(workspace, shell.setRepositoryFlowError);
  const { openUnsavedWorkspaceChange } = useOpenUnsavedWorkspaceChange({
    activeThread: workspace.activeThread,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });

  return {
    ...canvas,
    ...artifacts,
    ...agentSessions,
    ...terminalDelivery,
    createBrowserTab,
    createMarkdownTab,
    dismissWorkspaceTabs,
    moveWorkspaceTabToSplit,
    openBrowserUrl,
    openThreadConversation,
    openUnsavedWorkspaceChange,
    openWorkspaceDiff,
    openWorkspaceFile,
    resolveWorkspaceFileLink,
    startNewHarnessChat,
  };
}
