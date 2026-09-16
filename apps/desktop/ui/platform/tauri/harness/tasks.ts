import { TASK_PAGE_SIZE, type TaskPage } from '../../../entities/harness/model/tasks.js';
import { invokeFinite, invokeHarness } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** Load bounded Task navigation metadata from the native task store. */
export const loadTasks = (
  cursor: string | null = null,
  limit = TASK_PAGE_SIZE,
): Promise<TaskPage> =>
  isBrowserPreview
    ? Promise.resolve({ scopeId: 'browser-task-scope', tasks: [], nextCursor: null })
    : invokeFinite<TaskPage>('load_tasks', { cursor, limit });

/** Durably archive one standalone Task after its coding session has stopped. */
export const archiveTaskConversation = (conversationId: string): Promise<{ conversationId: string }> =>
  isBrowserPreview
    ? Promise.resolve({ conversationId })
    : invokeHarness<{ conversationId: string }>('archive_task_conversation', { conversation_id: conversationId });
