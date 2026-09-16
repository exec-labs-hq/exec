import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { openStoredChatTab } from '../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { openHarnessConversation } from '../../../platform/tauri/harness/conversations.js';
import type { RunView } from '../model/contracts.js';

interface UseDelegatedWorkerTabsOptions {
  activeThreadId: string | null;
  orchestrationRunsByThread: ReadonlyMap<string, RunView>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  warmManagedConversationWhenIdle: (conversationId: string) => void;
  workspaceTabsRef: MutableRefObject<WorkspaceTabsState>;
}

/** Opens admitted worker conversations as background ordinary chat tabs. */
export function useDelegatedWorkerTabs({
  activeThreadId,
  orchestrationRunsByThread,
  setRestoredConversationSnapshots,
  setWorkspaceTabs,
  warmManagedConversationWhenIdle,
  workspaceTabsRef,
}: UseDelegatedWorkerTabsOptions): void {
  useEffect(() => {
    if (!activeThreadId) return;
    const run = orchestrationRunsByThread.get(activeThreadId);
    if (!run) return;
    let cancelled = false;
    const openMissing = async (): Promise<void> => {
      for (const worker of run.workers) {
        if (!worker.conversationId) continue;
        const already = workspaceTabsRef.current.tabs.some(
          (tab) => tab.kind === 'chat' && tab.sessionId === worker.conversationId,
        );
        if (already) continue;
        try {
          const snapshot = await openHarnessConversation(worker.conversationId);
          if (cancelled) return;
          setRestoredConversationSnapshots((current) => ({
            ...current,
            [snapshot.binding.id]: snapshot,
          }));
          setWorkspaceTabs((current) => openStoredChatTab(
            current,
            {
              id: snapshot.binding.id,
              threadId: snapshot.binding.threadId,
              title: worker.title,
              harnessId: snapshot.binding.harnessId,
              selectedModelId: snapshot.binding.selectedModelId,
              delegation: { workerId: worker.id, roleName: worker.roleName },
            },
            { activate: false },
          ));
          warmManagedConversationWhenIdle(snapshot.binding.id);
        } catch {
          // A worker tab that cannot open yet is retried on the next snapshot.
        }
      }
    };
    void openMissing();
    return () => {
      cancelled = true;
    };
  }, [orchestrationRunsByThread, activeThreadId]);
}
