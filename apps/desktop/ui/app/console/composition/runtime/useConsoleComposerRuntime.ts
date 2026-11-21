import { useCallback } from 'react';

import {
  useEnsureHarnessSession,
  useSubmitHarnessText,
} from '../../../../features/conversations/public.js';
import {
  resolveSessionTarget,
  type SessionTargetRequest,
} from '../../../../features/conversations/session-target-public.js';
import type { TaskOpenOutcome } from '../../../../features/tasks/public.js';
import { resolveVoiceConversation } from './voice-conversation-owner.js';
import { useTaskHarnessSession } from '../../../../features/tasks/public.js';
import { useConsoleVoiceDestination } from './useConsoleVoiceDestination.js';
import { useConsolePromptDestination } from './useConsolePromptDestination.js';
import { useLessonVoice } from '../../../../features/intelligent-ui/public.js';
import { isLiveVoiceState, useVoiceTools, useVoiceTranscriptDelivery } from '../../../../features/voice/public.js';
import { getHarnessModels } from '../../../../platform/tauri/harness/catalog.js';
import { interruptHarnessSession } from '../../../../platform/tauri/harness/sessions.js';
import { openExecConsole } from '../../../../platform/tauri/voice.js';
import type { HomeLoopDraft } from '../../../../features/home/public.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { useConsoleConversationCore } from './useConsoleConversationCore.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleShellRuntime } from './useConsoleShellRuntime.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleComposerRuntimeInput {
  terminalDelivery?: Parameters<typeof useConsoleVoiceDestination>[0]['terminalDelivery'];
  conversation: ReturnType<typeof useConsoleConversationCore>;
  openTaskConversation?: (conversationId: string) => Promise<TaskOpenOutcome>;
  root: ReturnType<typeof useConsoleRootState>;
  shell: ReturnType<typeof useConsoleShellRuntime>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

function isFileTab(tab: WorkspaceTab | null | undefined) {
  return tab?.kind === 'edit' || tab?.kind === 'diff' || tab?.kind === 'markdown';
}

/** Assembles the final Composer and task session ports without duplicate state. */
export function useConsoleComposerRuntime({
  conversation,
  openTaskConversation,
  root,
  shell,
  workspace,
  terminalDelivery,
}: ConsoleComposerRuntimeInput) {
  const promptDestination = useConsolePromptDestination({ root, shell, workspace, openTask: openTaskConversation });
  const { ensureHarnessSession, startBackgroundChat, startFreshHarnessSession } = useEnsureHarnessSession({
    activeThread: workspace.activeThread,
    activeThreadIdRef: workspace.activeThreadIdRef,
    accountId: root.currentUser?.id ?? null,
    composerOwnerTab: conversation.composerOwnerTab,
    harnessReadyByConversation: root.harnessReadyByConversation,
    resumeManagedConversation: conversation.resumeManagedConversation,
    setRestoredConversationSnapshots: root.setRestoredConversationSnapshots,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  const ensureVoiceSession = useCallback(async (request: SessionTargetRequest) => {
    const tab = conversation.voiceOwnerWindowKey ? conversation.voiceOwnerTab : null;
    if (tab?.kind !== 'chat' || !tab.sessionId) return ensureHarnessSession(request);
    const target = resolveSessionTarget(request, {
      conversationId: tab.sessionId, harnessId: tab.harnessId, selectedModelId: tab.selectedModelId,
    });
    if (target.kind === 'create') {
      return tab.threadId ? startBackgroundChat(tab.threadId, target.harnessId, target.modelId) : ensureHarnessSession(request);
    }
    const cached = root.harnessReadyByConversation.current[target.conversationId];
    if (cached) {
      if (request.modelId && cached.binding) cached.binding.modelId = request.modelId;
      return cached;
    }
    return conversation.resumeManagedConversation(target.conversationId);
  }, [conversation, ensureHarnessSession, root.harnessReadyByConversation, startBackgroundChat]);
  const { submitHarnessText } = useSubmitHarnessText({
    setConversationResumeStates: root.setConversationResumeStates,
    setWorkspaceTabs: workspace.setWorkspaceTabs,
  });
  const taskHarness = useTaskHarnessSession({
    userId: root.currentUser?.id ?? null,
    navigationKey: JSON.stringify([root.route, workspace.activeThreadId, root.taskRuntimeState.activeTaskConversationId]),
    captureNavigation: shell.captureExplicitThreadAction,
    activeTaskConversationId: root.taskRuntimeState.activeTaskConversationId,
    activeTaskPurpose: conversation.activeTask ? conversation.activeTask.purpose ?? null : undefined,
    activeTaskConversationRef: root.taskRuntimeState.activeTaskConversationRef,
    activeTaskReady: conversation.activeTaskReady,
    activeTaskSnapshot: conversation.activeTaskSnapshot,
    harnessReadyByConversation: root.harnessReadyByConversation,
    refreshTasks: root.taskRuntimeState.refreshTasks,
    resumeManagedConversation: conversation.resumeManagedConversation,
    setActiveTaskConversationId: root.taskRuntimeState.setActiveTaskConversationId,
    setActiveThreadId: workspace.setActiveThreadId,
    setRestoredConversationSnapshots: root.setRestoredConversationSnapshots,
    setRouteDirect: shell.navigateAfterLeaveConfirmed,
    setTaskWorkspaceError: root.taskRuntimeState.setTaskWorkspaceError,
    taskPendingReadyRef: root.taskPendingReadyRef,
  });
  const taskComposerRuntime = {
    workspaceSelector: promptDestination.workspaceSelector,
    promptHandoff: promptDestination.handoff,
    accountId: root.currentUser?.id ?? null,
    activeTaskConversationId: root.taskRuntimeState.activeTaskConversationId,
    activeTaskSnapshot: conversation.activeTaskSnapshot,
    activeTaskReady: conversation.activeTaskReady,
    activeTaskConversationState: root.taskRuntimeState.activeTaskConversationId
      ? root.harnessConversationStates[root.taskRuntimeState.activeTaskConversationId]
      : undefined,
    activeTaskPurpose: taskHarness.activeTaskPurpose,
    storageStalled: root.storageHealth === 'stalled',
    onLoadModels: async (scopeId: string | null, harnessId: string) => {
      if (!scopeId) throw new Error('Tasks are still loading. Try again in a moment.');
      return (await getHarnessModels(scopeId, harnessId)).models;
    },
    onEnsureTaskSession: taskHarness.ensureTaskHarnessSession,
    onEngineChange: taskHarness.changeTaskEngine,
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
  const voice = useConsoleVoiceDestination({
    terminalDelivery,
    conversation,
    project: { ensure: ensureVoiceSession, startInThread: startBackgroundChat, submit: submitHarnessText },
    root,
    tasks: { ensure: taskHarness.ensureTaskHarnessSession, ensureVoice: taskHarness.ensureVoiceTaskSession, submit: taskHarness.submitTaskHarnessText,
      changeEngine: taskHarness.changeTaskEngine },
    workspace,
  });
  const lesson = useLessonVoice(isLiveVoiceState(root.voice.status.sessionState));
  const onOpenConversation = useCallback(async (conversationId: string | null): Promise<boolean> => {
    const intent = shell.captureExplicitThreadAction();
    if (!conversationId) { root.setRouteDirect('live'); return true; }
    try {
      const target = await resolveVoiceConversation(conversationId);
      if (!intent.current()) return false;
      if (!target.thread) return (await openTaskConversation?.(conversationId)) === 'opened';
      if (!(await shell.confirmLeave()) || !intent.current()) return false;
      await intent.recordThreadUse(target.thread.id);
      if (!intent.current()) return false;
      root.setRestoredConversationSnapshots((current) => ({ ...current, [conversationId]: target.snapshot }));
      workspace.openThreadWorkspace(target.thread.id, false, {
        id: conversationId, harnessId: target.snapshot.binding.harnessId, modelId: target.snapshot.binding.selectedModelId,
      });
      return true;
    } catch {
      if (intent.current()) shell.setRepositoryFlowError("Couldn't open this conversation. Try again.");
      return false;
    }
  }, [openTaskConversation, root, shell, workspace]);
  const delivery = useVoiceTranscriptDelivery({
    accountId: root.currentUser?.id ?? null,
    callLive: isLiveVoiceState(root.voice.status.sessionState),
    admit: voice.admit,
    composerOwnerTab: conversation.voiceOwnerTab,
    ensureHarnessSession: ensureVoiceSession,
    teaching: lesson.teaching,
    onLesson: async (conversationId) => {
      await Promise.allSettled([onOpenConversation(conversationId), openExecConsole()]);
    },
    onOpenConversation,
    setComposerSendFailure: conversation.setComposerSendFailure,
    submitHarnessText,
  });
  useVoiceTools({
    accountId: root.currentUser?.id ?? null,
    callSessionId: root.voice.status.liveSessionId,
    selectionRevision: voice.selectionRevision,
    callLive: isLiveVoiceState(root.voice.status.sessionState),
    destination: voice.destination,
    projects: voice.projects,
    agentPick: voice.agentPick,
    chooseDestination: voice.chooseDestination,
    chooseAgent: voice.chooseAgent,
    pickAgent: voice.pickAgent,
    loadModels: voice.loadModels,
    showRoute: openExecConsole,
    showLatestTask: () => {
      if (!delivery.openRequest()) return false;
      void openExecConsole().catch(() => undefined);
      return true;
    },
    stopRequest: delivery.stopRequest,
    steerRequest: delivery.steerRequest,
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
    lesson: { progress: lesson.progress, stop: lesson.stop },
    topBarFileName: activeFileTab?.title ?? null,
    voiceDestination: {
      agentPick: voice.agentPick,
      chooseAgent: voice.chooseAgent,
      chooseDestination: voice.chooseDestination,
      destination: voice.destination,
      open: voice.open,
      openChatAgent: voice.openChatAgent,
      openRequest: delivery.openRequest,
      pickAgent: voice.pickAgent,
      loadModels: voice.loadModels,
      projects: voice.projects,
      tasksAgent: voice.tasksAgent,
    },
    workspaceTitle,
    promptDestination,
  };
}
