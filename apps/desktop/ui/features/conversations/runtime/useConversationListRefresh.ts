import { useCallback, useEffect, useState } from 'react';

export interface ConversationListRefresh {
  conversationsVersion: number;
  invalidateConversationList: () => void;
}

/**
 * Invalidates durable conversation page one when its lifecycle metadata moves.
 * The picker retains and merges unloaded rows through its existing list model.
 */
export function useConversationListRefresh(
  harnessConversationStates: Readonly<Record<string, string>>,
): ConversationListRefresh {
  const [conversationsVersion, setConversationsVersion] = useState(0);
  const invalidateConversationList = useCallback((): void => {
    setConversationsVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    invalidateConversationList();
  }, [harnessConversationStates, invalidateConversationList]);

  return { conversationsVersion, invalidateConversationList };
}
