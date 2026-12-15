import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { updateHarnessConversationEngine } from '../../../platform/tauri/harness/conversations.js';

interface UseUpdateConversationEngineOptions {
  harnessReadyByConversation: MutableRefObject<Record<string, unknown>>;
  pendingHarnessResumeByConversation?: MutableRefObject<Record<string, Promise<unknown> | undefined>>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

export interface ConversationEngineSelection {
  harnessId: string;
  modelId: string | null;
}

/** Updates a bound project conversation's coding agent/model in-place and invalidates cached session readiness. */
export function useUpdateConversationEngine({
  harnessReadyByConversation,
  pendingHarnessResumeByConversation,
  setRestoredConversationSnapshots,
  setWorkspaceTabs,
}: UseUpdateConversationEngineOptions): {
  updateConversationEngine: (conversationId: string, selection: ConversationEngineSelection) => Promise<void>;
} {
  const inFlight = useRef(new Set<string>());

  const updateConversationEngine = useCallback(async (
    conversationId: string,
    selection: ConversationEngineSelection,
  ): Promise<void> => {
    if (inFlight.current.has(conversationId)) {
      throw Object.assign(
        new Error('This chat is already changing its coding agent or model.'),
        { code: 'conversation_busy' },
      );
    }
    inFlight.current.add(conversationId);
    try {
      const updated = await updateHarnessConversationEngine(
        conversationId,
        selection.harnessId,
        selection.modelId,
      );
      delete harnessReadyByConversation.current[conversationId];
      if (pendingHarnessResumeByConversation) {
        delete pendingHarnessResumeByConversation.current[conversationId];
      }
      setWorkspaceTabs((current) => ({
        ...current,
        tabs: current.tabs.map((tab) => (
          tab.kind === 'chat' && tab.sessionId === conversationId
            ? { ...tab, harnessId: updated.harnessId, selectedModelId: updated.selectedModelId }
            : tab
        )),
      }));
      setRestoredConversationSnapshots((current) => {
        const snapshot = current[conversationId];
        if (!snapshot) return current;
        return {
          ...current,
          [conversationId]: {
            ...snapshot,
            binding: {
              ...snapshot.binding,
              ...updated,
              harnessId: updated.harnessId,
              selectedModelId: updated.selectedModelId,
              nativeSessionId: updated.nativeSessionId ?? null,
              adapterVersion: updated.adapterVersion ?? null,
              state: updated.state,
            },
          },
        };
      });
    } finally {
      inFlight.current.delete(conversationId);
    }
  }, [
    harnessReadyByConversation,
    pendingHarnessResumeByConversation,
    setRestoredConversationSnapshots,
    setWorkspaceTabs,
  ]);

  return { updateConversationEngine };
}
