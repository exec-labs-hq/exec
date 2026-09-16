import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { MAX_WORKSPACE_TABS, pruneWorkspaceTabs } from '../../../entities/workspace-tab/model/limits.js';
import { saveStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import { archiveTaskConversation } from '../../../platform/tauri/harness/tasks.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import type { TaskState } from '../model/task-state.js';

export interface TaskRuntimeNavigationPort {
  navigate: (route: string) => void;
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
  const openTaskConversationNow = useCallback((conversationId: string): void => {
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
    navigation.withLeaveGuard(() => openTaskConversationNow(conversationId));
  }, [navigation, openTaskConversationNow]);

  const archiveTask = useCallback(async (conversationId: string): Promise<void> => {
    const taskSummary = task.taskState.tasks.find((item) => item.conversationId === conversationId);
    if (!taskSummary || !window.confirm(`Archive "${taskSummary.title}"?`)) return;

    try {
      await archiveTaskConversation(conversationId);
      task.setTaskState((current) => ({
        ...current,
        tasks: current.tasks.filter((item) => item.conversationId !== conversationId),
      }));
      if (task.activeTaskConversationId === conversationId) {
        task.setActiveTaskConversationId(null);
        task.activeTaskConversationRef.current = null;
        navigation.navigate('home');
      }
    } catch (error) {
      task.setTaskWorkspaceError(errorMessage(error));
    }
  }, [navigation, task]);

  return { archiveTask, openTaskConversation };
}
