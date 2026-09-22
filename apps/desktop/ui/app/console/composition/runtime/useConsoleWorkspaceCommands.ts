import {
  useHarnessRecoveryCommands,
  useThreadConversationNavigation,
} from '../../../../features/conversations/public.js';
import { useDelegatedWorkerTabs } from '../../../../features/orchestration/public.js';
import { useOpenReviewFinding, useReviewFindingComposerAction } from '../../../../features/reviews/public.js';
import { planMatchesRepository, usePlanTabCommands } from '../../../../features/goals/public.js';
import {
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
import { latestRepositoryThread } from '../../../../entities/workspace/model/latest-repository-thread.js';
import { UNTITLED_PLAN_TITLE } from '../../../../features/goals/public.js';
import type { useConsoleConversationCore } from './useConsoleConversationCore.js';
import type { useConsolePlanFlows } from './useConsolePlanFlows.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleWorkspaceCommandsInput {
  conversation: ReturnType<typeof useConsoleConversationCore>;
  plans: ReturnType<typeof useConsolePlanFlows>;
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  terminal: ReturnType<typeof useTerminalTabCommands>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Composes final workspace, terminal, review, and recovery command ports. */
export function useConsoleWorkspaceCommands({ conversation, plans, root, shell, terminal, workspace }: ConsoleWorkspaceCommandsInput) {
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
  const { createMarkdownTab } = useMarkdownTabCommands({
    activeThread: workspace.activeThread,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  const { createPlanTab } = usePlanTabCommands({
    activeRepository: workspace.activeRepository,
    activeThreadIdRef: workspace.activeThreadIdRef,
    confirmLeave: shell.confirmLeave,
    currentUserId: root.currentUser?.id,
    latestRepositoryThread,
    openPlanInWorkspace: plans.openPlanInWorkspace,
    planMatchesRepository,
    plans: root.cadence.plans,
    repositoryFlowBusy: shell.repositoryFlowBusy,
    setRepositoryFlowError: shell.setRepositoryFlowError,
    startPlanFlow: plans.startPlanFlow,
    untitledPlanTitle: UNTITLED_PLAN_TITLE,
    workspaceThreads: root.workspace.threads,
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
    createMarkdownTab,
    createPlanTab,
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
