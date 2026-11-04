import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import { loadTasks } from '../../../platform/tauri/harness/tasks.js';
import { onArchiveRestored } from '../../../platform/tauri/projects/archive-events.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { emptyTaskState, mergeTaskPage, taskStateFromPage, type TaskState } from '../model/task-state.js';

export interface TaskRuntimeState {
  activeTaskConversationId: string | null;
  activeTaskConversationRef: MutableRefObject<string | null>;
  loadMoreTasks: () => Promise<void>;
  refreshTasks: (isCurrent?: () => boolean) => Promise<void>;
  setActiveTaskConversationId: Dispatch<SetStateAction<string | null>>;
  setTaskState: Dispatch<SetStateAction<TaskState>>;
  setTaskWorkspaceError: Dispatch<SetStateAction<string | null>>;
  taskState: TaskState;
  taskWorkspaceError: string | null;
}

/** Owns the durable Task list, its paging fence, and the selected Task identity. */
export function useTaskState(): TaskRuntimeState {
  const [taskState, setTaskState] = useState(emptyTaskState);
  const [activeTaskConversationId, setActiveTaskConversationId] = useState<string | null>(null);
  const activeTaskConversationRef = useRef<string | null>(null);
  activeTaskConversationRef.current = activeTaskConversationId;
  const [taskWorkspaceError, setTaskWorkspaceError] = useState<string | null>(null);
  const taskRefreshGeneration = useRef(0);

  const refreshTasks = useCallback(async (isCurrent: () => boolean = () => true): Promise<void> => {
    const generation = ++taskRefreshGeneration.current;
    try {
      const page = await loadTasks();
      if (generation !== taskRefreshGeneration.current || !isCurrent()) return;
      setTaskState(taskStateFromPage(page));
      setTaskWorkspaceError(null);
    } catch (error) {
      if (generation === taskRefreshGeneration.current && isCurrent()) setTaskWorkspaceError(errorMessage(error));
    }
  }, []);

  const loadMoreTasks = useCallback(async (): Promise<void> => {
    if (!taskState.nextCursor) return;
    const generation = ++taskRefreshGeneration.current;
    try {
      const page = await loadTasks(taskState.nextCursor);
      if (generation !== taskRefreshGeneration.current) return;
      setTaskState((current) => mergeTaskPage(current, page));
    } catch (error) {
      if (generation === taskRefreshGeneration.current) setTaskWorkspaceError(errorMessage(error));
    }
  }, [taskState.nextCursor]);

  useEffect(() => {
    void refreshTasks();
    return onArchiveRestored((kind) => {
      if (kind === 'task') void refreshTasks();
    });
  }, [refreshTasks]);

  return {
    activeTaskConversationId,
    activeTaskConversationRef,
    loadMoreTasks,
    refreshTasks,
    setActiveTaskConversationId,
    setTaskState,
    setTaskWorkspaceError,
    taskState,
    taskWorkspaceError,
  };
}
