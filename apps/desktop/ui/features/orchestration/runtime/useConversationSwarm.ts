import { useCallback, useRef, useState } from 'react';

import { orchestrationSetSwarm } from '../api/swarm.js';
import { useSavedSwarm } from './useSavedSwarm.js';

interface Draft { accountId: string | null; enabled: boolean }
interface Stored {
  conversationId: string;
  enabled: boolean;
  owner: object;
}

/**
 * A chat's Swarm switch, as the prompt box shows it. A chat starts with it off.
 *
 * Once the chat exists the switch is read from, and saved to, the chat itself, so it can change at
 * any time and always matches what the agent in that chat is held to. Before the chat exists there
 * is nothing to save to, so the choice is held as a draft and saved by `applyToSession` as soon as
 * the first message has a session to go to.
 */
export function useConversationSwarm(conversationId: string | null, accountId: string | null) {
  const [stored, setStored] = useState<Draft>({ accountId, enabled: false });
  const appliedDraft = useRef<Stored | null>(null);
  const saved = useSavedSwarm(conversationId, accountId);
  // A draft belongs to one account. Another account starts off, and the old one never comes back.
  if (stored.accountId !== accountId) {
    setStored({ accountId, enabled: false });
    appliedDraft.current = null;
  }
  const draft = stored.accountId === accountId && stored.enabled;
  const setDraft = useCallback((enabled: boolean) => setStored({ accountId, enabled }), [accountId]);

  const onChange = useCallback((next: boolean): void => {
    if (!saved.isCurrent()) return;
    saved.clearError();
    if (conversationId) saved.onChange(next);
    else setDraft(next);
  }, [conversationId, setDraft, saved.isCurrent, saved.clearError, saved.onChange]);

  const applyToSession = useCallback(async (readyConversationId: string): Promise<void> => {
    if (conversationId || (!draft && !appliedDraft.current)) return;
    if (!saved.ownsTarget(readyConversationId)) throw new Error('This chat is no longer open.');
    appliedDraft.current = { conversationId: readyConversationId, enabled: draft, owner: saved.lifetime };
    const { enabled } = await orchestrationSetSwarm(readyConversationId, draft);
    if (!saved.ownsTarget(readyConversationId)) throw new Error('This chat is no longer open.');
    saved.confirmTarget(readyConversationId, enabled);
  }, [conversationId, draft, saved.ownsTarget, saved.confirmTarget, saved.lifetime]);

  const onSessionAccepted = useCallback((readyConversationId: string): void => {
    if (!saved.ownsTarget(readyConversationId) || appliedDraft.current?.conversationId !== readyConversationId
      || !saved.ownsDraft(appliedDraft.current.owner, readyConversationId)) return;
    appliedDraft.current = null;
    setDraft(false);
  }, [saved.ownsTarget, saved.ownsDraft, setDraft]);

  return {
    enabled: conversationId ? saved.enabled : draft,
    error: saved.error, disabledReason: saved.disabledReason, refreshAvailability: saved.refreshAvailability,
    clearError: saved.clearError, onChange, applyToSession, onSessionAccepted,
  };
}
