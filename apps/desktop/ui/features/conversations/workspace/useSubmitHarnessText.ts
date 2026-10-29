import { useCallback, type Dispatch, type SetStateAction } from 'react';

import { nameChatFromFirstMessage } from '../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { createHarnessSession, sendHarnessText } from '../../../platform/tauri/harness/sessions.js';

type HarnessSessionReady = Awaited<ReturnType<typeof createHarnessSession>>;
type ConversationResumeState = 'resuming' | 'failed';

interface UseSubmitHarnessTextOptions {
  setConversationResumeStates: Dispatch<SetStateAction<Record<string, ConversationResumeState>>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

/** Sends an accepted workspace message before clearing its retry state or naming its tab. */
export function useSubmitHarnessText({
  setConversationResumeStates,
  setWorkspaceTabs,
}: UseSubmitHarnessTextOptions): {
  submitHarnessText: (
    text: string,
    pastedText: readonly { text: string }[],
    displayText: string,
    ready: HarnessSessionReady,
    effort?: string | null,
  ) => Promise<void>;
} {
  const submitHarnessText = useCallback(async (
    text: string,
    pastedText: readonly { text: string }[],
    displayText: string,
    ready: HarnessSessionReady,
    effort: string | null = null,
  ): Promise<void> => {
    await sendHarnessText(ready.binding.sessionId, text, pastedText, displayText, undefined, effort);
    setConversationResumeStates((current) => {
      if (!current[ready.binding.sessionId]) return current;
      const next = { ...current };
      delete next[ready.binding.sessionId];
      return next;
    });
    setWorkspaceTabs((current) => nameChatFromFirstMessage(current, ready.binding.sessionId, displayText, pastedText));
  }, [setConversationResumeStates, setWorkspaceTabs]);

  return { submitHarnessText };
}
