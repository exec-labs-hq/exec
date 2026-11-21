import { useEffect } from 'react';
import { useLoopsRouteContext } from '../../../../features/loops/public.js';
import {
  useConversationListRefresh,
  useManagedConversationResume,
  useManagedConversationWarmup,
  useOpenSavedConversation,
  useComposerRuntime,
} from '../../../../features/conversations/public.js';
import { selectActiveTask } from '../../../../features/tasks/public.js';
import { chatInTabWindow, useFocusedTabWindow } from '../../../../features/workspace/public.js';
import { UNTITLED_CHAT_TITLE, reconcileBoundChatTabs } from '../../../../entities/workspace-tab/model/chat-tabs.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleConversationCoreInput {
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Composes persisted conversation state with the final destination controller. */
export function useConsoleConversationCore({ root, shell, workspace }: ConsoleConversationCoreInput) {
  const loops = useLoopsRouteContext({
    clearDraftOutsideNewRoute: root.homeDraft.clearLoopDraftOutsideNewRoute,
    route: root.route,
  });
  const activeTask = selectActiveTask({
    activeTaskConversationId: root.taskRuntimeState.activeTaskConversationId,
    readyByConversation: root.harnessReadyByConversation.current,
    snapshots: root.restoredConversationSnapshots,
    tasks: root.taskRuntimeState.taskState.tasks,
  });
  const { conversationsVersion, invalidateConversationList } = useConversationListRefresh(
    root.harnessConversationStates,
  );
  const { resumeManagedConversation } = useManagedConversationResume({
    harnessReadyByConversation: root.harnessReadyByConversation,
    pendingHarnessResumeByConversation: root.pendingHarnessResumeByConversation,
    setConversationResumeStates: root.setConversationResumeStates,
  });
  const { warmManagedConversationWhenIdle } = useManagedConversationWarmup({
    cancelPendingManagedWarm: root.cancelPendingManagedWarm,
    harnessReadyByConversation: root.harnessReadyByConversation,
    pendingManagedWarmConversationId: root.pendingManagedWarmConversationId,
    resumeManagedConversation,
    resumedConversationIds: root.resumedConversationIds,
  });
  const { openSavedConversation } = useOpenSavedConversation({
    activeThread: workspace.activeThread,
    activeThreadIdRef: workspace.activeThreadIdRef,
    setRepositoryFlowError: shell.setRepositoryFlowError,
    setRestoredConversationSnapshots: root.setRestoredConversationSnapshots,
    setRouteDirect: root.setRouteDirect,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    workspaceTabsRef: workspace.workspaceTabsRef,
    setWorkspaceSplit: workspace.setWorkspaceSplit,
    setActiveTaskConversationId: root.taskRuntimeState.setActiveTaskConversationId,
    warmManagedConversationWhenIdle,
  });
  // The conversation, not the tab, owns its agent and model. This also repairs
  // tabs an older build wrote wrongly and persisted.
  const { restoredConversationSnapshots } = root;
  const { setWorkspaceTabs, workspaceTabs } = workspace;
  useEffect(() => {
    setWorkspaceTabs((current) => reconcileBoundChatTabs(current, restoredConversationSnapshots));
  }, [restoredConversationSnapshots, setWorkspaceTabs, workspaceTabs]);
  const createChat = (): void => {
    workspace.setWorkspaceTabs((current) => ({ ...current, activeId: '' }));
    root.setRouteDirect('live');
  };
  const composer = useComposerRuntime({
    lifetimeKey: JSON.stringify([root.currentUser?.id ?? 'signed-out', workspace.activeThreadId]),
    home: {
      pendingComposerPastedText: root.homeDraft.pendingComposerPastedText,
      pendingComposerText: root.homeDraft.pendingComposerText,
      takePendingComposerPastedText: root.homeDraft.takePendingComposerPastedText,
      takePendingComposerText: root.homeDraft.takePendingComposerText,
    },
    workspace: {
      activeTaskConversationId: root.taskRuntimeState.activeTaskConversationId,
      activeThreadId: workspace.activeThread?.id ?? null,
      activeWorkspaceTab: workspace.activeWorkspaceTab,
      conversationsVersion,
      hasActiveThread: workspace.activeThread !== null,
      hasWorkspaceSplit: workspace.hasWorkspaceSplit,
      isLive: root.routeState.isLive,
      physicalLeftWorkspaceTab: workspace.physicalLeftWorkspaceTab,
      primaryWorkspaceTab: workspace.primaryWorkspaceTab,
      split: workspace.workspaceSplit,
      splitWorkspaceTab: workspace.splitWorkspaceTab,
      splitContainerWidth: workspace.workspaceSplitContainerWidth,
      splitLeftWidth: workspace.effectiveLeftWidth,
      untitledConversationTitle: UNTITLED_CHAT_TITLE,
      workspaceTabs: workspace.workspaceTabs,
    },
  }, {
    workspace: {
      createConversation: createChat,
      openSavedConversation,
      setActiveThreadId: workspace.setActiveThreadId,
      setWorkspaceRailVisibility: workspace.setWorkspaceRailVisibility,
      setWorkspaceSplit: workspace.setWorkspaceSplit,
      setWorkspaceTabs: workspace.setWorkspaceTabs,
    },
  });

  useEffect(() => () => composer.releaseCanvasPin(), [root.currentUser?.id, composer.releaseCanvasPin]);

  // Voice is aimed at the chat in the tab window the person last worked in, so a hotkey pressed there
  // reaches that chat with its own agent and model; anywhere else it follows the chat on screen.
  const focusedTabWindow = useFocusedTabWindow();
  const windowedChat = chatInTabWindow(
    focusedTabWindow,
    [...workspace.workspaceTabs.tabs, ...Object.values(workspace.workspaceTabsByThreadRef.current).flatMap((state) => state.tabs)],
    (threadId) => threadId !== null && root.workspace.threads.some((thread) => (
      thread.id === threadId && thread.repositoryId === workspace.activeRepository?.id)),
  );

  return {
    ...activeTask,
    ...composer,
    ...loops,
    conversationsVersion,
    createChat,
    invalidateConversationList,
    openSavedConversation,
    resumeManagedConversation,
    voiceOwnerWindowKey: windowedChat?.detachedWindow ?? null,
    voiceOwnerTab: windowedChat ?? composer.composerOwnerTab,
    warmManagedConversationWhenIdle,
  };
}
