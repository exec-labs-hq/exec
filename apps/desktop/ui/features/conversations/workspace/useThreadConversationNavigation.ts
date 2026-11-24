import { useCallback, useEffect, type MutableRefObject } from 'react';

interface ThreadConversationRequest {
  threadId: string;
  conversationId: string;
}

interface UseThreadConversationNavigationOptions {
  activeThreadId: string | null;
  /** True once the workspace list contains the active worktree. Opening a chat needs it. */
  activeThreadReady: boolean;
  activeThreadIdRef: MutableRefObject<string | null>;
  navigate: (target: string) => void;
  openSavedConversation: (item: { conversationId: string }) => Promise<boolean>;
  pendingThreadConversationRef: MutableRefObject<ThreadConversationRequest | null>;
}

/**
 * Opens a saved conversation only after its owning worktree is active and loaded. A worktree that was
 * just created (a Loop run) can become active before the workspace list has it, so the request waits.
 */
export function useThreadConversationNavigation({
  activeThreadId,
  activeThreadReady,
  activeThreadIdRef,
  navigate,
  openSavedConversation,
  pendingThreadConversationRef,
}: UseThreadConversationNavigationOptions): {
  openThreadConversation: (threadId: string, conversationId: string) => void;
} {
  const openThreadConversation = useCallback((threadId: string, conversationId: string): void => {
    if (activeThreadIdRef.current === threadId && activeThreadReady) {
      void openSavedConversation({ conversationId });
      return;
    }
    pendingThreadConversationRef.current = { threadId, conversationId };
    if (activeThreadIdRef.current !== threadId) navigate(`thread:${threadId}`);
  }, [activeThreadIdRef, activeThreadReady, navigate, openSavedConversation, pendingThreadConversationRef]);

  useEffect(() => {
    const pending = pendingThreadConversationRef.current;
    if (pending && pending.threadId === activeThreadId && activeThreadReady) {
      pendingThreadConversationRef.current = null;
      void openSavedConversation({ conversationId: pending.conversationId });
    }
  }, [activeThreadId, activeThreadReady]);

  return { openThreadConversation };
}
