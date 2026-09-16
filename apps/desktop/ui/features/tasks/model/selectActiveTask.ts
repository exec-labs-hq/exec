import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { TaskSummary } from '../../../entities/harness/model/tasks.js';

export interface ActiveTaskSelection<TSessionReady> {
  activeTask: TaskSummary | null;
  activeTaskReady: TSessionReady | undefined;
  activeTaskSnapshot: HarnessConversationSnapshot | undefined;
}

/**
 * Resolves task-view state from the selected task conversation only.
 * Workspace tab and thread selection intentionally have no bearing here.
 */
export function selectActiveTask<TSessionReady>({
  activeTaskConversationId,
  readyByConversation,
  snapshots,
  tasks,
}: {
  activeTaskConversationId: string | null;
  readyByConversation: Readonly<Record<string, TSessionReady>>;
  snapshots: Readonly<Record<string, HarnessConversationSnapshot>>;
  tasks: readonly TaskSummary[];
}): ActiveTaskSelection<TSessionReady> {
  if (!activeTaskConversationId) {
    return {
      activeTask: null,
      activeTaskReady: undefined,
      activeTaskSnapshot: undefined,
    };
  }

  return {
    activeTask: tasks.find((task) => task.conversationId === activeTaskConversationId) ?? null,
    activeTaskReady: readyByConversation[activeTaskConversationId],
    activeTaskSnapshot: snapshots[activeTaskConversationId],
  };
}
