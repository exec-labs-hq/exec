import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { MAX_WORKSPACE_TABS, pruneWorkspaceTabs } from '../../../entities/workspace-tab/model/limits.js';
import { saveStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import { archiveTaskConversation } from '../../../platform/tauri/harness/tasks.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { archiveOutcomeUnknown, reconcileArchive } from '../runtime/task-archive-reconcile.js';
import type { TaskState } from '../model/task-state.js';

export interface TaskRuntimeNavigationPort {
  confirmLeave: () => Promise<boolean>;
  navigateAfterLeaveConfirmed: (route: string) => void;
  withLeaveGuard: (action: () => void) => void;
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
  setRouteDirect: (route: string) => void;
}

export interface TaskRuntimeWorkspacePort {
  activeThreadIdRef: MutableRefObject<string | null>;
  workspaceTabsByThreadRef: MutableRefObject<Record<string, WorkspaceTabsState>>;
  workspaceTabsRef: MutableRefObject<WorkspaceTabsState>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

export interface TaskRuntimeStatePort {
  activeTaskConversationId: string | null;
  activeTaskConversationRef: MutableRefObject<string | null>;
  taskState: TaskState;
  setActiveTaskConversationId: Dispatch<SetStateAction<string | null>>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setTaskState: Dispatch<SetStateAction<TaskState>>;
  setTaskWorkspaceError: Dispatch<SetStateAction<string | null>>;
}

interface UseTaskRuntimeOptions {
  navigation: TaskRuntimeNavigationPort;
  task: TaskRuntimeStatePort;
  warmManagedConversationWhenIdle: (conversationId: string) => void;
  workspace: TaskRuntimeWorkspacePort;
}

/** Opens a task's durable conversation without allowing an open surface to be lost. */
export function useTaskRuntime({
  navigation,
  task,
  warmManagedConversationWhenIdle,
  workspace,
}: UseTaskRuntimeOptions): {
  archiveTask: (conversationId: string) => Promise<void>;
  openTaskConversation: (conversationId: string) => void;
} {
  const archivingTasks = useRef(new Set<string>());
  const taskStateRef = useRef(task.taskState);
  taskStateRef.current = task.taskState;
  const mounted = useRef(true);
  const scopeEpoch = useRef(0);
  const seenScope = useRef(task.taskState.scopeId);
  if (seenScope.current !== task.taskState.scopeId) {
    seenScope.current = task.taskState.scopeId;
    scopeEpoch.current += 1;
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const openTaskConversationNow = useCallback((conversationId: string): void => {
    if (archivingTasks.current.has(conversationId)
      || !taskStateRef.current.tasks.some(item => item.conversationId === conversationId)) return;
    task.activeTaskConversationRef.current = conversationId;
    const currentThreadId = workspace.activeThreadIdRef.current;
    if (currentThreadId) {
      const pruned = pruneWorkspaceTabs(workspace.workspaceTabsRef.current, MAX_WORKSPACE_TABS);
      workspace.workspaceTabsByThreadRef.current[currentThreadId] = pruned;
      saveStoredWorkspaceTabs(currentThreadId, pruned);
    }
    task.setActiveTaskConversationId(conversationId);
    navigation.setActiveThreadId(null);
    workspace.setWorkspaceTabs(emptyWorkspaceTabs());
    navigation.setRouteDirect('live');
    void openHarnessConversation(conversationId).then((snapshot) => {
      task.setRestoredConversationSnapshots((current) => ({
        ...current,
        [snapshot.binding.id]: snapshot,
      }));
      if (task.activeTaskConversationRef.current === conversationId) {
        warmManagedConversationWhenIdle(snapshot.binding.id);
      }
    }).catch((error) => {
      if (task.activeTaskConversationRef.current === conversationId) {
        task.setTaskWorkspaceError(errorMessage(error));
      }
    });
  }, [navigation, task, warmManagedConversationWhenIdle, workspace]);

  const openTaskConversation = useCallback((conversationId: string): void => {
    if (archivingTasks.current.has(conversationId)) return;
    navigation.withLeaveGuard(() => openTaskConversationNow(conversationId));
  }, [navigation, openTaskConversationNow]);

  const archiveTask = useCallback(async (conversationId: string): Promise<void> => {
    if (archivingTasks.current.has(conversationId)
      || !taskStateRef.current.tasks.some(item => item.conversationId === conversationId)) return;
    archivingTasks.current.add(conversationId);
    const scopeId = taskStateRef.current.scopeId;
    const epoch = scopeEpoch.current;
    const isCurrent = (): boolean => mounted.current && scopeEpoch.current === epoch;

    try {
      let leaveConfirmed = false;
      if (task.activeTaskConversationRef.current === conversationId) {
        if (!(await navigation.confirmLeave())) return;
        leaveConfirmed = true;
      }
      if (!isCurrent()) return;
      const previous = taskStateRef.current.tasks.find(item => item.conversationId === conversationId);
      try {
        await archiveTaskConversation(conversationId);
      } catch (error) {
        if (!archiveOutcomeUnknown(error)) throw error;
        const outcome = await reconcileArchive({ conversationId, previous, scopeId, isCurrent });
        if (outcome === 'unproven') throw error;
        if (outcome === 'stale') return;
      }
      if (!isCurrent()) return;
      const removeArchivedTask = (current: TaskState): TaskState => ({
        ...current,
        tasks: current.scopeId === scopeId
          ? current.tasks.filter((item) => item.conversationId !== conversationId)
          : current.tasks,
      });
      taskStateRef.current = removeArchivedTask(taskStateRef.current);
      task.setTaskState(removeArchivedTask);
      if (leaveConfirmed && task.activeTaskConversationRef.current === conversationId) {
        task.setActiveTaskConversationId(null);
        task.activeTaskConversationRef.current = null;
        navigation.navigateAfterLeaveConfirmed('home');
      }
    } catch (error) {
      if (isCurrent()) task.setTaskWorkspaceError(errorMessage(error));
    } finally {
      archivingTasks.current.delete(conversationId);
    }
  }, [navigation, task]);

  return { archiveTask, openTaskConversation };
}
