import { useCallback, useMemo, useState } from 'react';

import type { ComposerContextItem } from '../../../../features/conversations/public.js';

interface Attached { readonly conversationId: string; readonly item: ComposerContextItem }

/** Chips from Ask about this, scoped to the chat they were attached in. */
export function useTaskAskAbout(activeConversationId: string | null) {
  const [attached, setAttached] = useState<readonly Attached[]>([]);
  const add = useCallback((conversationId: string, item: ComposerContextItem) => {
    setAttached((current) => current.some((a) => a.conversationId === conversationId && a.item.id === item.id)
      ? current : [...current, { conversationId, item }]);
  }, []);
  const items = useMemo(
    () => attached.filter((a) => a.conversationId === activeConversationId).map((a) => a.item),
    [attached, activeConversationId],
  );
  const remove = useCallback((id: string) => {
    setAttached((current) => current.filter((a) => !(a.conversationId === activeConversationId && a.item.id === id)));
  }, [activeConversationId]);
  const clear = useCallback(() => {
    setAttached((current) => current.filter((a) => a.conversationId !== activeConversationId));
  }, [activeConversationId]);
  return { items, add, remove, clear };
}
