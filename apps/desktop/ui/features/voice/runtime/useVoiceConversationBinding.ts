import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { bindVoiceConversation, releaseVoiceInput } from '../../../platform/tauri/voice.js';
import { isOnboardingActive, useOnboardingActive } from '../../onboarding/public.js';
import { conversationFailureDisposition, maySynchronizeConversation } from './conversation-recovery.js';
import type { ServiceHealthPayload } from '../../../platform/tauri/event-contract.js';

interface UseVoiceConversationBindingOptions {
  activeThread: Thread | null;
  chatBindingOwned?: () => boolean;
  /** True while the person is talking or Exec is answering. Rebinding must not cut that off. */
  callActive: boolean;
  composerOwnerTab: WorkspaceTab | null;
  /** The chat is shown in its own window, whose worktree need not be the one on screen here. */
  ownerInWindow?: boolean;
  conversationRetry: number;
  coreState: ServiceHealthPayload['state'] | undefined;
  refresh: () => Promise<ServiceHealthPayload[]>;
  setConversationSyncFailed: Dispatch<SetStateAction<boolean>>;
  voiceInputEnabled: boolean;
}

/**
 * Keeps Voice bound for as long as it is enabled and the runtime is healthy.
 *
 * The chat on screen (or in the tab window being worked in), when it is an eligible project chat, is
 * named so a call is recorded against it and dictation types into it. On any other screen (Home, a Task, a new chat) Voice is bound to no
 * chat, so the hotkey works everywhere and each spoken request goes where its destination says.
 */
export function useVoiceConversationBinding({
  activeThread,
  chatBindingOwned,
  callActive,
  composerOwnerTab,
  ownerInWindow = false,
  conversationRetry,
  coreState,
  refresh,
  setConversationSyncFailed,
  voiceInputEnabled,
}: UseVoiceConversationBindingOptions): void {
  // What was last bound, by every input that picks the destination. A call starting or ending is not
  // one of them, so a rebind postponed by a call happens once and nothing else is disturbed.
  const onboarding = useOnboardingActive();
  const bound = useRef<string | null>(null);
  useEffect(() => {
    if (!voiceInputEnabled || coreState !== 'healthy' || onboarding) {
      bound.current = null; // The runtime or onboarding may leave the host without its Console binding.
      return;
    }
    if (chatBindingOwned?.()) {
      bound.current = null;
      return;
    }
    if (callActive) return;
    const chat = composerOwnerTab?.kind === 'chat' ? composerOwnerTab : null;
    // Only a chat that belongs to the open worktree is named. Anything else binds to no chat rather
    // than to a chat whose worktree is not the one on screen.
    const named = chat !== null && maySynchronizeConversation(coreState, Boolean(chat.sessionId), Boolean(activeThread))
      && (ownerInWindow || chat.threadId === null || chat.threadId === activeThread?.id)
      ? chat
      : null;
    const key = [activeThread?.id, composerOwnerTab?.id, named?.sessionId, ownerInWindow, conversationRetry].join('|');
    if (bound.current === key) return;
    let cancelled = false;
    void (async () => {
      try {
        await releaseVoiceInput();
        if (chatBindingOwned?.() || isOnboardingActive()) { bound.current = null; return; }
        if (cancelled) return;
        await bindVoiceConversation(named?.sessionId ?? null);
        if (!cancelled) {
          bound.current = key;
          setConversationSyncFailed(false);
        }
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
  }, [activeThread?.id, callActive, chatBindingOwned, composerOwnerTab?.id, composerOwnerTab?.kind === 'chat' ? composerOwnerTab.sessionId : null,
    onboarding, ownerInWindow, conversationRetry, coreState, refresh, voiceInputEnabled]);
}
