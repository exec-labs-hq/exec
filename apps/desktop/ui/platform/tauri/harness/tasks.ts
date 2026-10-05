import {
  TASK_PAGE_SIZE,
  type TaskPage,
} from '../../../entities/harness/model/tasks.js';
import { invokeFinite, invokeHarness } from '../client.js';
import type { OperationSnapshot } from '../operations.js';
import { waitForOperation } from '../projects/operations.js';
import { isBrowserPreview } from '../runtime.js';
import { notifyArchiveRestored } from '../projects/archive-events.js';

/** Load bounded Task navigation metadata from the native task store. */
export const loadTasks = (
  cursor: string | null = null,
  limit = TASK_PAGE_SIZE,
): Promise<TaskPage> =>
  isBrowserPreview
    ? Promise.resolve({
        scopeId: 'browser-task-scope',
        tasks: [],
        nextCursor: null,
      })
    : invokeFinite<TaskPage>('load_tasks', { cursor, limit });

/** Durably archive one standalone Task after its coding session has stopped. */
export const archiveTaskConversation = (
  conversationId: string,
): Promise<{ conversationId: string }> =>
  isBrowserPreview
    ? Promise.resolve({ conversationId })
    : invokeHarness<{ conversationId: string }>('archive_task_conversation', { conversation_id: conversationId });

/** Archived tasks share the bounded task paging contract, never project IDs. */
export const loadArchivedTasks = (
  cursor: string | null = null,
  limit = TASK_PAGE_SIZE,
): Promise<TaskPage> =>
  isBrowserPreview
    ? Promise.resolve({
        scopeId: 'browser-task-scope',
        tasks: [],
        nextCursor: null,
      })
    : invokeFinite<TaskPage>('load_tasks', { cursor, limit, archived: true });

export async function deleteArchivedTask(
  conversationId: string,
): Promise<void> {
  if (isBrowserPreview) return;
  const accepted = await invokeFinite<OperationSnapshot<{ deleted: boolean }>>(
    'start_delete_archived_task',
    { conversation_id: conversationId },
  );
  await waitForOperation(accepted);
}

/** Retain the Task's conversation and provider session, clearing only archival. */
export async function restoreArchivedTask(conversationId: string): Promise<void> {
  if (!isBrowserPreview) {
    await invokeFinite<{ conversationId: string }>('restore_archived_task', {
      conversation_id: conversationId,
    });
  }
  notifyArchiveRestored('task');
}
