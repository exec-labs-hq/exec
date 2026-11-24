import type { TaskPage, TaskSummary } from '../../../entities/harness/model/tasks.js';

export interface TaskState {
  /** False until the first list has arrived, so an empty list is not mistaken for no bots. */
  loaded: boolean;
  tasks: TaskSummary[];
  nextCursor: string | null;
}

export function emptyTaskState(): TaskState {
  return {
    loaded: false,
    tasks: [],
    nextCursor: null,
  };
}

export function taskStateFromPage(page: TaskPage): TaskState {
  return {
    loaded: true,
    tasks: page.tasks,
    nextCursor: page.nextCursor,
  };
}

export function mergeTaskPage(current: TaskState, page: TaskPage): TaskState {
  const tasks = new Map(current.tasks.map((task) => [task.conversationId, task]));
  for (const task of page.tasks) tasks.set(task.conversationId, task);
  return {
    loaded: true,
    tasks: [...tasks.values()].sort((a, b) =>
      b.updatedAt - a.updatedAt || b.conversationId.localeCompare(a.conversationId),
    ),
    nextCursor: page.nextCursor,
  };
}
