import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { openStoredChatTab } from '../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';

interface UseOpenSavedConversationOptions {
  activeThread: Thread | null;
  activeThreadIdRef: MutableRefObject<string | null>;
  setRepositoryFlowError: Dispatch<SetStateAction<string | null>>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  warmManagedConversationWhenIdle: (conversationId: string) => void;
}

/** Opens one saved conversation in its active worktree and seeds its snapshot. */
export function useOpenSavedConversation({
  activeThread,
  activeThreadIdRef,
  setRepositoryFlowError,
  setRestoredConversationSnapshots,
  setRouteDirect,
  setWorkspaceTabs,
  warmManagedConversationWhenIdle,
}: UseOpenSavedConversationOptions): {
  openSavedConversation: (item: { conversationId: string }) => Promise<boolean>;
} {
  const openSavedConversation = useCallback(async (
    item: { conversationId: string },
  ): Promise<boolean> => {
    if (!activeThread) return false;
    const threadId = activeThread.id;
    setRouteDirect('live');
    try {
      const snapshot = await openHarnessConversation(item.conversationId);
      setRestoredConversationSnapshots((current) => ({
        ...current,
        [snapshot.binding.id]: snapshot,
      }));
      setWorkspaceTabs((current) => openStoredChatTab(current, {
        id: snapshot.binding.id,
        threadId: snapshot.binding.threadId,
        title: snapshot.binding.title,
        harnessId: snapshot.binding.harnessId,
        selectedModelId: snapshot.binding.selectedModelId,
      }));
      warmManagedConversationWhenIdle(snapshot.binding.id);
      return true;
    } catch {
      // The conversation could not be opened at all, so no tab was created and
      // no durable pointer moved. Report it only while the person is still in
      // the worktree they clicked in.
      if (threadId === activeThreadIdRef.current) {
        setRepositoryFlowError('Conversation history could not be loaded. Try again.');
      }
      return false;
    }
  }, [
    activeThread,
    activeThreadIdRef,
    setRepositoryFlowError,
    setRestoredConversationSnapshots,
    setRouteDirect,
    setWorkspaceTabs,
    warmManagedConversationWhenIdle,
  ]);

  return { openSavedConversation };
}
