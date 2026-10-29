import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { openStoredChatTab } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { revealTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import { revealWorkspaceSplitTab, type WorkspaceSplit } from '../../workspace/tabs/public.js';

interface UseOpenSavedConversationOptions {
  activeThread: Thread | null;
  activeThreadIdRef: MutableRefObject<string | null>;
  setRepositoryFlowError: Dispatch<SetStateAction<string | null>>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: MutableRefObject<WorkspaceTabsState>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  setActiveTaskConversationId: Dispatch<SetStateAction<string | null>>;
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
  workspaceTabsRef,
  setWorkspaceSplit,
  setActiveTaskConversationId,
  warmManagedConversationWhenIdle,
}: UseOpenSavedConversationOptions): {
  openSavedConversation: (item: { conversationId: string }) => Promise<boolean>;
} {
  const openSavedConversation = useCallback(async (
    item: { conversationId: string },
  ): Promise<boolean> => {
    if (!activeThread) return false;
    const threadId = activeThread.id;
    const reveal = (tabId: string): void => {
      setActiveTaskConversationId(null);
      setWorkspaceSplit((current) => revealWorkspaceSplitTab(current, workspaceTabsRef.current, tabId));
      setRouteDirect('live');
    };
    const existing = workspaceTabsRef.current.tabs.find((tab) => tab.kind === 'chat' && tab.sessionId === item.conversationId);
    if (existing) {
      setWorkspaceTabs((current) => revealTab(current, existing.id));
      reveal(existing.id);
      return true;
    }
    try {
      const snapshot = await openHarnessConversation(item.conversationId);
      if (activeThreadIdRef.current !== threadId) return false;
      const restored = workspaceTabsRef.current.tabs.find((tab) => tab.kind === 'chat' && tab.sessionId === snapshot.binding.id);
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
      reveal(restored?.id ?? snapshot.binding.id);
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
    workspaceTabsRef,
    setWorkspaceSplit,
    setActiveTaskConversationId,
    warmManagedConversationWhenIdle,
  ]);

  return { openSavedConversation };
}
