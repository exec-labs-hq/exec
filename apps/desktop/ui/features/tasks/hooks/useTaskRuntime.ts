import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { MAX_WORKSPACE_TABS, pruneWorkspaceTabs } from '../../../entities/workspace-tab/model/limits.js';
import { saveStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import { archiveTaskConversation } from '../../../platform/tauri/harness/tasks.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { isServiceError } from '../../../platform/tauri/client.js';
import { archiveOutcomeUnknown, reconcileArchive } from '../runtime/task-archive-reconcile.js';
import type { TaskState } from '../model/task-state.js';

export interface TaskRuntimeNavigationPort {
  confirmLeave: () => Promise<boolean>;
  navigateAfterLeaveConfirmed: (route: string) => void;
  /** Captured per open so a newer explicit navigation wins over a late completion. */
  captureNavigation: () => { current: () => boolean };
  setActiveThreadId: Dispatch<SetStateAction<string | null>>;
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
  /** A new account invalidates every in-flight open and archive. */
  accountId: string | null;
  taskState: TaskState;
  setActiveTaskConversationId: Dispatch<SetStateAction<string | null>>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setTaskState: Dispatch<SetStateAction<TaskState>>;
  setTaskWorkspaceError: Dispatch<SetStateAction<string | null>>;
}

/** How a lookup-first open ended. Only 'unavailable' means the task cannot be shown. */
export type TaskOpenOutcome = 'opened' | 'declined' | 'superseded' | 'unavailable' | 'failed';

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
  /** Opens a native-owned conversation while its caller still wants it. */
  openTaskConversation: (conversationId: string, keepOpening?: () => boolean) => Promise<TaskOpenOutcome>;
} {
  const archivingTasks = useRef(new Set<string>());
  const taskStateRef = useRef(task.taskState);
  taskStateRef.current = task.taskState;
  const mounted = useRef(true);
  const accountEpoch = useRef(0);
  const seenAccount = useRef(task.accountId);
  if (seenAccount.current !== task.accountId) {
    seenAccount.current = task.accountId;
    accountEpoch.current += 1;
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const openSequence = useRef(0);
  /**
   * Native resolves ownership and archived state first, so list membership never decides.
   * Every commit follows the lookup and the leave confirmation, and only if this is still
   * the newest open for this account, mount and navigation intent.
   */
  const openTaskConversation = useCallback(async (conversationId: string, keepOpening?: () => boolean): Promise<TaskOpenOutcome> => {
    if (archivingTasks.current.has(conversationId)) return 'unavailable';
    const listed = taskStateRef.current.tasks.some(item => item.conversationId === conversationId);
    const intent = navigation.captureNavigation();
    const sequence = ++openSequence.current;
    const epoch = accountEpoch.current;
    const isCurrent = (): boolean => mounted.current && accountEpoch.current === epoch
      && (keepOpening?.() ?? true) && openSequence.current === sequence && intent.current() && !archivingTasks.current.has(conversationId);
    try {
      let snapshot: HarnessConversationSnapshot;
      try {
        snapshot = await openHarnessConversation(conversationId);
      } catch (error) {
        if (!isCurrent()) return 'superseded';
        const unavailable = isServiceError(error) && error.code === 'conversation_unavailable';
        if (listed || !unavailable) task.setTaskWorkspaceError(errorMessage(error, "Couldn't open this conversation. Try again."));
        return unavailable ? 'unavailable' : 'failed';
      }
      if (!isCurrent()) return 'superseded';
      const mayLeave = await navigation.confirmLeave();
      if (!isCurrent()) return 'superseded';
      if (!mayLeave) return 'declined';
      const currentThreadId = workspace.activeThreadIdRef.current;
      if (currentThreadId) {
        const pruned = pruneWorkspaceTabs(workspace.workspaceTabsRef.current, MAX_WORKSPACE_TABS);
        workspace.workspaceTabsByThreadRef.current[currentThreadId] = pruned;
        saveStoredWorkspaceTabs(currentThreadId, pruned);
      }
      task.activeTaskConversationRef.current = conversationId;
      task.setActiveTaskConversationId(conversationId);
      workspace.activeThreadIdRef.current = null;
      navigation.setActiveThreadId(null);
      workspace.setWorkspaceTabs(emptyWorkspaceTabs());
      task.setRestoredConversationSnapshots((current) => ({ ...current, [snapshot.binding.id]: snapshot }));
      navigation.navigateAfterLeaveConfirmed('live');
      // Native marks archived history read-only: it is shown, never warmed or resumed.
      const unstarted = snapshot.binding.nativeSessionId === null && snapshot.binding.adapterVersion === null
        && snapshot.items?.length === 0;
      if (!snapshot.readOnly && !unstarted) warmManagedConversationWhenIdle(snapshot.binding.id);
      return 'opened';
    } catch (error) {
      if (!isCurrent()) return 'superseded';
      task.setTaskWorkspaceError(errorMessage(error));
      return 'failed';
    }
  }, [navigation, task, warmManagedConversationWhenIdle, workspace]);

  const archiveTask = useCallback(async (conversationId: string): Promise<void> => {
    if (archivingTasks.current.has(conversationId)
      || !taskStateRef.current.tasks.some(item => item.conversationId === conversationId)) return;
    archivingTasks.current.add(conversationId);
    const epoch = accountEpoch.current;
    const isCurrent = (): boolean => mounted.current && accountEpoch.current === epoch;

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
        const outcome = await reconcileArchive({ conversationId, previous, isCurrent });
        if (outcome === 'unproven') throw error;
        if (outcome === 'stale') return;
      }
      if (!isCurrent()) return;
      const removeArchivedTask = (current: TaskState): TaskState => ({
        ...current,
        tasks: current.tasks.filter((item) => item.conversationId !== conversationId),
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
