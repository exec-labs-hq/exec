import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { bindVoiceConversation, releaseVoiceInput } from '../../../platform/tauri/voice.js';
import { conversationFailureDisposition, maySynchronizeConversation } from './conversation-recovery.js';
import type { ServiceHealthPayload } from '../../../platform/tauri/event-contract.js';

interface UseVoiceConversationBindingOptions {
  activeThread: Thread | null;
  /** True while the person is talking or Exec is answering. Rebinding must not cut that off. */
  callActive: boolean;
  composerOwnerTab: WorkspaceTab | null;
  conversationRetry: number;
  coreState: ServiceHealthPayload['state'] | undefined;
  refresh: () => Promise<ServiceHealthPayload[]>;
  setConversationSyncFailed: Dispatch<SetStateAction<boolean>>;
  voiceInputEnabled: boolean;
}

/**
 * Keeps Voice bound for as long as it is enabled and the runtime is healthy.
 *
 * The chat on screen, when it is an eligible project chat, is named so a call is recorded against it
 * and dictation types into it. On any other screen (Home, a Task, a new chat) Voice is bound to no
 * chat, so the hotkey works everywhere and each spoken request goes where its destination says.
 */
export function useVoiceConversationBinding({
  activeThread,
  callActive,
  composerOwnerTab,
  conversationRetry,
  coreState,
  refresh,
  setConversationSyncFailed,
  voiceInputEnabled,
}: UseVoiceConversationBindingOptions): void {
  // Read at the moment of rebinding, not a reason to rebind.
  const callActiveRef = useRef(callActive);
  callActiveRef.current = callActive;
  useEffect(() => {
    if (!voiceInputEnabled) return;
    if (coreState !== 'healthy') return;
    const chat = composerOwnerTab?.kind === 'chat' ? composerOwnerTab : null;
    // Only a chat that belongs to the open worktree is named. Anything else binds to no chat rather
    // than to a chat whose worktree is not the one on screen.
    const named = chat !== null && maySynchronizeConversation(coreState, Boolean(chat.sessionId), Boolean(activeThread))
      && (chat.threadId === null || chat.threadId === activeThread?.id)
      ? chat
      : null;
    let cancelled = false;
    void (async () => {
      try {
        // Releasing drops a held or locked microphone. Do that when moving between chats, never in
        // the middle of a call, which would hang up on the person while Exec is still answering.
        if (!callActiveRef.current) await releaseVoiceInput();
        if (cancelled) return;
        await bindVoiceConversation(named?.sessionId ?? null);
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
  }, [activeThread?.id, composerOwnerTab?.id, composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null,
    conversationRetry, coreState, refresh, voiceInputEnabled]);
}
