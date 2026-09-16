import { useEffect, type Dispatch, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { openStoredChatTab } from '../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { restoreHarnessConversation } from '../../../platform/tauri/harness/conversations.js';

interface UseThreadConversationRestoreOptions {
  activeThread: Thread | null;
  setRepositoryFlowError: Dispatch<SetStateAction<string | null>>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  warmManagedConversationWhenIdle: (conversationId: string) => void;
}

/** Paints the active thread's durable conversation before warming its session. */
export function useThreadConversationRestore({
  activeThread,
  setRepositoryFlowError,
  setRestoredConversationSnapshots,
  setWorkspaceTabs,
  warmManagedConversationWhenIdle,
}: UseThreadConversationRestoreOptions): void {
  useEffect(() => {
    if (!activeThread) return;
    let cancelled = false;
    void restoreHarnessConversation(activeThread.id).then((snapshot) => {
      if (cancelled || !snapshot) return;
      const conversation = snapshot.binding;
      setRestoredConversationSnapshots((current) => ({ ...current, [conversation.id]: snapshot }));
      setWorkspaceTabs((current) => openStoredChatTab(current, conversation, { activate: !current.activeId }));
      warmManagedConversationWhenIdle(conversation.id);
    }).catch(() => setRepositoryFlowError('Conversation history could not be loaded. Try again.'));
    return () => { cancelled = true; };
  }, [activeThread?.id]);
}
