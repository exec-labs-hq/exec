import { useCallback, useEffect, useMemo, useState } from 'react';

import type { ComposerContextItem } from '../../../../features/conversations/public.js';

interface Attached { readonly conversationId: string; readonly item: ComposerContextItem }
/** An earlier task waiting to be continued by the next new task, on the agent the person picked. */
interface PendingFork { readonly harnessId: string; readonly item: ComposerContextItem }

/**
 * Chips from Ask about this, scoped to the chat they were attached in, plus the one pending fork.
 * A fork belongs to the next new task (no active chat) and is dropped once any task is open.
 */
export function useTaskAskAbout(activeConversationId: string | null) {
  const [attached, setAttached] = useState<readonly Attached[]>([]);
  const [fork, setFork] = useState<PendingFork | null>(null);
  useEffect(() => { if (activeConversationId !== null) setFork(null); }, [activeConversationId]);
  const add = useCallback((conversationId: string, item: ComposerContextItem) => {
    setAttached((current) => current.some((a) => a.conversationId === conversationId && a.item.id === item.id)
      ? current : [...current, { conversationId, item }]);
  }, []);
  const startFork = useCallback((harnessId: string, item: ComposerContextItem) => setFork({ harnessId, item }), []);
  const forkHere = fork !== null && activeConversationId === null;
  const items = useMemo(
    () => [
      ...attached.filter((a) => a.conversationId === activeConversationId).map((a) => a.item),
      ...(forkHere ? [fork.item] : []),
    ],
    [attached, activeConversationId, forkHere, fork],
  );
  const remove = useCallback((id: string) => {
    setAttached((current) => current.filter((a) => !(a.conversationId === activeConversationId && a.item.id === id)));
    setFork((current) => (current?.item.id === id ? null : current));
  }, [activeConversationId]);
  const clear = useCallback(() => {
    setAttached((current) => current.filter((a) => a.conversationId !== activeConversationId));
    if (activeConversationId === null) setFork(null);
  }, [activeConversationId]);
  return { items, add, remove, clear, startFork, forkHarnessId: forkHere ? fork.harnessId : null };
}
