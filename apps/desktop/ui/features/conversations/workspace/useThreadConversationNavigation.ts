import { useCallback, useEffect, type MutableRefObject } from 'react';

interface ThreadConversationRequest {
  threadId: string;
  conversationId: string;
}

interface UseThreadConversationNavigationOptions {
  activeThreadId: string | null;
  activeThreadIdRef: MutableRefObject<string | null>;
  navigate: (target: string) => void;
  openSavedConversation: (item: { conversationId: string }) => Promise<boolean>;
  pendingThreadConversationRef: MutableRefObject<ThreadConversationRequest | null>;
}

/** Opens a saved conversation only after its owning worktree becomes active. */
export function useThreadConversationNavigation({
  activeThreadId,
  activeThreadIdRef,
  navigate,
  openSavedConversation,
  pendingThreadConversationRef,
}: UseThreadConversationNavigationOptions): {
  openThreadConversation: (threadId: string, conversationId: string) => void;
} {
  const openThreadConversation = useCallback((threadId: string, conversationId: string): void => {
    if (activeThreadIdRef.current === threadId) {
      void openSavedConversation({ conversationId });
      return;
    }
    pendingThreadConversationRef.current = { threadId, conversationId };
    navigate(`thread:${threadId}`);
  }, [activeThreadIdRef, navigate, openSavedConversation, pendingThreadConversationRef]);

  useEffect(() => {
    const pending = pendingThreadConversationRef.current;
    if (pending && pending.threadId === activeThreadId) {
      pendingThreadConversationRef.current = null;
      void openSavedConversation({ conversationId: pending.conversationId });
    }
  }, [activeThreadId]);

  return { openThreadConversation };
}
