import {
  useActiveChatThreadBinding,
  useThreadConversationRestore,
} from '../../../../features/conversations/public.js';
import { useRetainedTerminalTabs } from '../../../../features/terminal/public.js';
import { useTaskRuntime } from '../../../../features/tasks/public.js';
import { isLiveVoiceState, useVoiceConversationBinding } from '../../../../features/voice/public.js';
import { useOnboardingActive, useVoiceUnlocked } from '../../../../features/onboarding/public.js';
import type { useConsoleConversationCore } from './useConsoleConversationCore.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleConversationLifecycleInput {
  conversation: ReturnType<typeof useConsoleConversationCore>;
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Attaches final conversation, task, Voice, and retained-terminal lifecycles. */
export function useConsoleConversationLifecycle({ conversation, root, shell, workspace }: ConsoleConversationLifecycleInput) {
  const onboarding = useOnboardingActive();
  const voiceUnlocked = typeof useVoiceUnlocked === 'function' ? useVoiceUnlocked() : true;
  const task = useTaskRuntime({
    navigation: {
      confirmLeave: shell.confirmLeave,
      navigateAfterLeaveConfirmed: shell.navigateAfterLeaveConfirmed,
      captureNavigation: shell.captureExplicitThreadAction,
      setActiveThreadId: workspace.setActiveThreadId,
    },
    task: {
      activeTaskConversationId: root.taskRuntimeState.activeTaskConversationId,
      activeTaskConversationRef: root.taskRuntimeState.activeTaskConversationRef,
      accountId: root.currentUser?.id ?? null,
      taskState: root.taskRuntimeState.taskState,
      setActiveTaskConversationId: root.taskRuntimeState.setActiveTaskConversationId,
      setRestoredConversationSnapshots: root.setRestoredConversationSnapshots,
      setTaskState: root.taskRuntimeState.setTaskState,
      setTaskWorkspaceError: root.taskRuntimeState.setTaskWorkspaceError,
    },
    warmManagedConversationWhenIdle: conversation.warmManagedConversationWhenIdle,
    workspace: {
      activeThreadIdRef: workspace.activeThreadIdRef,
      workspaceTabsByThreadRef: workspace.workspaceTabsByThreadRef,
      workspaceTabsRef: workspace.workspaceTabsRef,
      setWorkspaceTabs: workspace.setWorkspaceTabs,
    },
  });
  useThreadConversationRestore({
    activeThread: workspace.activeThread,
    setRepositoryFlowError: shell.setRepositoryFlowError,
    setRestoredConversationSnapshots: root.setRestoredConversationSnapshots,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
    warmManagedConversationWhenIdle: conversation.warmManagedConversationWhenIdle,
  });
  useActiveChatThreadBinding({
    activeThread: workspace.activeThread,
    activeWorkspaceTab: workspace.activeWorkspaceTab,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  useVoiceConversationBinding({
    activeThread: workspace.activeThread,
    callActive: isLiveVoiceState(root.voice.status.sessionState)
      || root.voice.status.preparingChat || root.voice.status.chatTarget != null,
    chatBindingOwned: root.voice.actions?.chatBindingOwned,
    composerOwnerTab: conversation.voiceOwnerTab,
    ownerInWindow: conversation.voiceOwnerWindowKey !== null,
    conversationRetry: root.conversationRetry,
    coreState: root.health.core?.state,
    refresh: root.refresh,
    setConversationSyncFailed: root.setConversationSyncFailed,
    voiceInputEnabled: root.voiceInputEnabled && voiceUnlocked && !onboarding,
  });
  useRetainedTerminalTabs({
    activeThreadId: workspace.activeThreadId,
    backgroundRevision: workspace.backgroundTabsRevision,
    workspaceTabs: workspace.workspaceTabs,
    workspaceTabsByThreadRef: workspace.workspaceTabsByThreadRef,
  });
  return task;
}
