import { useCallback } from 'react';

import {
  useEnsureHarnessSession,
  useSubmitHarnessText,
} from '../../../../features/conversations/public.js';
import { useTaskHarnessSession } from '../../../../features/tasks/public.js';
import { useVoiceTranscriptDelivery } from '../../../../features/voice/public.js';
import { getHarnessModels } from '../../../../platform/tauri/harness/catalog.js';
import { interruptHarnessSession } from '../../../../platform/tauri/harness/sessions.js';
import type { HomeLoopDraft } from '../../../../features/home/public.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { useConsoleConversationCore } from './useConsoleConversationCore.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleComposerRuntimeInput {
  conversation: ReturnType<typeof useConsoleConversationCore>;
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

function isFileTab(tab: WorkspaceTab | null | undefined) {
  return tab?.kind === 'edit' || tab?.kind === 'diff' || tab?.kind === 'markdown';
}

/** Assembles the final Composer and task session ports without duplicate state. */
export function useConsoleComposerRuntime({ conversation, root, shell, workspace }: ConsoleComposerRuntimeInput) {
  const { ensureHarnessSession, startFreshHarnessSession } = useEnsureHarnessSession({
    activeThread: workspace.activeThread,
    composerOwnerTab: conversation.composerOwnerTab,
    harnessReadyByConversation: root.harnessReadyByConversation,
    resumeManagedConversation: conversation.resumeManagedConversation,
    setRestoredConversationSnapshots: root.setRestoredConversationSnapshots,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  const { submitHarnessText } = useSubmitHarnessText({
    setConversationResumeStates: root.setConversationResumeStates,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  const taskHarness = useTaskHarnessSession({
    userId: root.currentUser?.id ?? null,
    navigationKey: JSON.stringify([root.route, workspace.activeThreadId, root.taskRuntimeState.activeTaskConversationId]),
    captureNavigation: shell.captureExplicitThreadAction,
    activeTaskConversationId: root.taskRuntimeState.activeTaskConversationId,
    activeTaskConversationRef: root.taskRuntimeState.activeTaskConversationRef,
    activeTaskReady: conversation.activeTaskReady,
    activeTaskSnapshot: conversation.activeTaskSnapshot,
    harnessReadyByConversation: root.harnessReadyByConversation,
    refreshTasks: root.taskRuntimeState.refreshTasks,
    resumeManagedConversation: conversation.resumeManagedConversation,
    setActiveTaskConversationId: root.taskRuntimeState.setActiveTaskConversationId,
    setActiveThreadId: workspace.setActiveThreadId,
    setRestoredConversationSnapshots: root.setRestoredConversationSnapshots,
    setRouteDirect: root.setRouteDirect,
    setTaskWorkspaceError: root.taskRuntimeState.setTaskWorkspaceError,
    taskPendingReadyRef: root.taskPendingReadyRef,
  });
  const taskComposerRuntime = {
    accountId: root.currentUser?.id ?? null,
    activeTaskConversationId: root.taskRuntimeState.activeTaskConversationId,
    activeTaskSnapshot: conversation.activeTaskSnapshot,
    activeTaskReady: conversation.activeTaskReady,
    activeTaskConversationState: root.taskRuntimeState.activeTaskConversationId
      ? root.harnessConversationStates[root.taskRuntimeState.activeTaskConversationId]
      : undefined,
    storageStalled: root.storageHealth === 'stalled',
    onLoadModels: async (scopeId: string | null, harnessId: string) => {
      if (!scopeId) throw new Error('Tasks are still loading. Try again in a moment.');
      return (await getHarnessModels(scopeId, harnessId)).models;
    },
    onEnsureTaskSession: taskHarness.ensureTaskHarnessSession,
    onSubmitText: taskHarness.submitTaskHarnessText,
    onInvokeCommand: taskHarness.invokeTaskHarnessCommand,
    onInterrupt: async (conversationId: string) => {
      await interruptHarnessSession(conversationId);
    },
    onOpenAgentSettings: () => shell.navigate('settings:agents'),
  };
  const startHomeLoop = useCallback((draft: HomeLoopDraft): void => {
    root.homeDraft.startLoopDraft(draft);
    shell.navigate('loop-new');
  }, [root.homeDraft, shell.navigate]);
  useVoiceTranscriptDelivery({
    composerOwnerTab: conversation.composerOwnerTab,
    ensureHarnessSession,
    setComposerSendFailure: conversation.setComposerSendFailure,
    submitHarnessText,
  });
  const activeFileTab = root.routeState.isLive
    ? isFileTab(workspace.activeWorkspaceTab)
      ? workspace.activeWorkspaceTab
      : isFileTab(workspace.splitWorkspaceTab)
        ? workspace.splitWorkspaceTab
        : null
    : null;
  const workspaceTitle = root.taskRuntimeState.activeTaskConversationId
    ? conversation.activeTask?.title ?? 'Task'
    : workspace.activeWorkspaceTab?.title ?? workspace.activeRepository?.name ?? 'Exec';
  return {
    ensureHarnessSession,
    startFreshHarnessSession,
    startHomeLoop,
    submitHarnessText,
    taskComposerRuntime,
    topBarFileName: activeFileTab?.title ?? null,
    workspaceTitle,
  };
}
