import { useCallback, useEffect, useState } from 'react';

import { orchestrationGetSwarm, orchestrationSetSwarm } from '../api/swarm.js';

const SAVE_FAILED = 'Your choice was not saved. Try again.';

interface Stored {
  conversationId: string;
  enabled: boolean;
}

/**
 * A chat's Swarm switch, as the prompt box shows it. A chat starts with it off.
 *
 * Once the chat exists the switch is read from, and saved to, the chat itself, so it can change at
 * any time and always matches what the agent in that chat is held to. Before the chat exists there
 * is nothing to save to, so the choice is held as a draft and saved by `applyToSession` as soon as
 * the first message has a session to go to.
 */
export function useConversationSwarm(conversationId: string | null) {
  const [stored, setStored] = useState<Stored | null>(null);
  const [draft, setDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    if (!conversationId) return;
    let cancelled = false;
    void orchestrationGetSwarm(conversationId).then(
      ({ enabled }) => { if (!cancelled) setStored({ conversationId, enabled }); },
      // A read that fails leaves it off, which is also what the agent is held to.
      () => { if (!cancelled) setStored({ conversationId, enabled: false }); },
    );
    return () => { cancelled = true; };
  }, [conversationId]);

  const enabled = conversationId
    ? stored?.conversationId === conversationId && stored.enabled
    : draft;

  const onChange = useCallback((next: boolean): void => {
    setError(null);
    if (!conversationId) {
      setDraft(next);
      return;
    }
    const previous = stored?.conversationId === conversationId ? stored.enabled : false;
    setStored({ conversationId, enabled: next });
    void orchestrationSetSwarm(conversationId, next).catch(() => {
      setStored({ conversationId, enabled: previous });
      setError(SAVE_FAILED);
    });
  }, [conversationId, stored]);

  const applyToSession = useCallback(async (readyConversationId: string): Promise<void> => {
    if (!draft) return;
    await orchestrationSetSwarm(readyConversationId, true);
    setStored({ conversationId: readyConversationId, enabled: true });
    setDraft(false);
  }, [draft]);

  const clearError = useCallback((): void => setError(null), []);

  return { enabled, error, clearError, onChange, applyToSession };
}
