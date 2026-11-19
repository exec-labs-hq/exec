import { useEffect, useState } from 'react';
import { harnessPersonalIdentityGet } from '../../../platform/tauri/harness/personal-identity.js';

/** An off-page task's native identity distinguishes Bots from legacy task chats. */
export function useTaskPurpose(accountId: string | null, conversationId: string | null, listed: 'personal' | null | undefined) {
  const owner = JSON.stringify([accountId, conversationId]);
  const [resolved, setResolved] = useState<{ owner: string; purpose: 'personal' | null } | null>(null);
  useEffect(() => {
    if (!accountId || !conversationId || listed !== undefined) return;
    let live = true;
    void harnessPersonalIdentityGet(conversationId).then(result => {
      if (!live) return;
      if (result.ok || (result.code === 'read_only' && result.identity)) setResolved({ owner, purpose: 'personal' });
      else if (result.code === 'unavailable') setResolved({ owner, purpose: null });
    }).catch(() => { /* Keep changing unavailable until ownership can be resolved on reopening. */ });
    return () => { live = false; };
  }, [accountId, conversationId, listed, owner]);
  return listed !== undefined ? listed : resolved?.owner === owner ? resolved.purpose : undefined;
}
