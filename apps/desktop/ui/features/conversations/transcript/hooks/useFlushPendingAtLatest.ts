import { useEffect, type Dispatch, type SetStateAction } from 'react';

import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';
import { mergeHarnessLedgerItems } from '../model/ledger.js';

interface FlushPendingAtLatestOptions {
  isAtLatest: boolean;
  pendingItems: HarnessLedgerItem[];
  setItems: Dispatch<SetStateAction<HarnessLedgerItem[]>>;
  setPendingItems: Dispatch<SetStateAction<HarnessLedgerItem[]>>;
}

/**
 * Items that arrive while the reader is scrolled away wait as "pending". A
 * reader who scrolls back to the end by hand is looking at the latest, so
 * those items join the transcript instead of waiting for a "Jump to latest"
 * click that would otherwise stay on screen over the bottom.
 */
export function useFlushPendingAtLatest({
  isAtLatest,
  pendingItems,
  setItems,
  setPendingItems,
}: FlushPendingAtLatestOptions): void {
  useEffect(() => {
    if (!isAtLatest || pendingItems.length === 0) return;
    setItems((current) => mergeHarnessLedgerItems(current, pendingItems));
    setPendingItems([]);
  }, [isAtLatest, pendingItems, setItems, setPendingItems]);
}
