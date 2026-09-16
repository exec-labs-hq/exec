import { useEffect, type Dispatch, type SetStateAction } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { bindVoiceConversation, releaseVoiceInput } from '../../../platform/tauri/voice.js';
import { conversationFailureDisposition, maySynchronizeConversation } from './conversation-recovery.js';
import type { ServiceHealthPayload } from '../../../platform/tauri/event-contract.js';

interface UseVoiceConversationBindingOptions {
  activeThread: Thread | null;
  composerOwnerTab: WorkspaceTab | null;
  conversationRetry: number;
  coreState: ServiceHealthPayload['state'] | undefined;
  refresh: () => Promise<ServiceHealthPayload[]>;
  setConversationSyncFailed: Dispatch<SetStateAction<boolean>>;
  setVoiceMode: Dispatch<SetStateAction<boolean>>;
  voiceInputEnabled: boolean;
}

/** Claims Voice only for the active worktree's eligible chat conversation. */
export function useVoiceConversationBinding({
  activeThread,
  composerOwnerTab,
  conversationRetry,
  coreState,
  refresh,
  setConversationSyncFailed,
  setVoiceMode,
  voiceInputEnabled,
}: UseVoiceConversationBindingOptions): void {
  useEffect(() => {
    if (!voiceInputEnabled) return;
    const sessionId = composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null;
    if (composerOwnerTab?.kind !== 'chat') return;
    if (!maySynchronizeConversation(coreState, Boolean(sessionId), Boolean(activeThread))) return;
    setVoiceMode(false);
    let cancelled = false;
    void (async () => {
      try {
        await releaseVoiceInput();
        if (cancelled || composerOwnerTab.kind !== 'chat' || !composerOwnerTab.sessionId || !activeThread
            || (composerOwnerTab.threadId !== null && composerOwnerTab.threadId !== activeThread.id)) return;
        await bindVoiceConversation(composerOwnerTab.sessionId);
        if (!cancelled) setConversationSyncFailed(false);
      } catch {
        // A rejection after healthy health can mean the runtime died between
        // renders. Refresh once before choosing global recovery or scoped retry.
        const health = await refresh();
        if (!cancelled && conversationFailureDisposition(health) === 'scoped_retry') {
          setConversationSyncFailed(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [activeThread?.id, composerOwnerTab?.id, conversationRetry, coreState, refresh, voiceInputEnabled]);
}
