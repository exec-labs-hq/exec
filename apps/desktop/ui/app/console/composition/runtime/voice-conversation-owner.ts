import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type { Thread } from '../../../../entities/workspace/model/workspace.js';
import { openHarnessConversation } from '../../../../platform/tauri/harness/conversations.js';
import { loadArchivedWorkspace, loadWorkspace } from '../../../../platform/tauri/projects/workspace.js';

/** Native lookup is the authority; a tab or current voice destination never grants chat ownership. */
export async function resolveVoiceConversation(conversationId: string): Promise<{
  snapshot: HarnessConversationSnapshot; thread: Thread | null;
}> {
  const snapshot = await openHarnessConversation(conversationId);
  const [active, archived] = await Promise.all([loadWorkspace(), loadArchivedWorkspace()]);
  return { snapshot, thread: [...active.threads, ...archived.threads].find((thread) => thread.id === snapshot.binding.threadId) ?? null };
}
