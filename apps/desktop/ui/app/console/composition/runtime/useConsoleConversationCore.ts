import { useLoopsRouteContext } from '../../../../features/loops/public.js';
import {
  useConversationListRefresh,
  useManagedConversationResume,
  useManagedConversationWarmup,
  useOpenSavedConversation,
  useComposerRuntime,
} from '../../../../features/conversations/public.js';
import { selectActiveTask } from '../../../../features/tasks/public.js';
import { usePlanWorkContext, usePlanWorkStrip } from '../../../../features/goals/public.js';
import { UNTITLED_CHAT_TITLE } from '../../../../entities/workspace-tab/model/chat-tabs.js';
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
  const planWorkContext = usePlanWorkContext({
    threadId: workspace.activeThreadId,
    wakeToken: root.planWorkWake,
  });
  const planWorkStrip = usePlanWorkStrip();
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
    warmManagedConversationWhenIdle,
  });
  const createChat = (): void => {
    workspace.setWorkspaceTabs((current) => ({ ...current, activeId: '' }));
    root.setRouteDirect('live');
  };
  const composer = useComposerRuntime({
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
      confirmLeave: shell.confirmLeave,
      createConversation: createChat,
      openSavedConversation,
      setActiveThreadId: workspace.setActiveThreadId,
      setWorkspaceRailVisibility: workspace.setWorkspaceRailVisibility,
      setWorkspaceTabs: workspace.setWorkspaceTabs,
    },
  });

  return {
    ...activeTask,
    ...composer,
    ...loops,
    ...planWorkStrip,
    conversationsVersion,
    createChat,
    invalidateConversationList,
    openSavedConversation,
    planWorkContext,
    resumeManagedConversation,
    warmManagedConversationWhenIdle,
  };
}
