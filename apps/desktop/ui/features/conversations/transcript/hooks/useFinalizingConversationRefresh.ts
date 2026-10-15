import { useEffect } from 'react';
import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../entities/harness/model/ledger.js';
import { getHarnessConversationPageBefore } from '../../../../platform/tauri/harness/snapshots.js';

/** Recheck finalizing turns without publishing into a later conversation. */
export function useFinalizingConversationRefresh(
  conversationId: string,
  turns: readonly HarnessLedgerTurn[],
  onRefresh: (items: HarnessLedgerItem[], turns: HarnessLedgerTurn[]) => void,
): void {
  useEffect(() => {
    if (!conversationId || !turns.some(turn => turn.lifecycleState === 'finalizing')) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void getHarnessConversationPageBefore(conversationId, null).then(snapshot => {
        if (!cancelled) onRefresh(snapshot.items, snapshot.turns);
      }).catch(() => undefined); // Keep the existing persistence recovery visible.
    }, 1500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [conversationId, turns]);
}
