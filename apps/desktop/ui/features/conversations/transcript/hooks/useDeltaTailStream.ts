import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';

import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';
import { readLiveTailBuffer, retainLiveTailOwner } from '../model/live-tail-buffer.js';
import {
  applyDeltaFragments,
  eventDeltaFragment,
  newestAssistantSequence,
  type DeltaFragment,
  type TurnDeltaTail,
} from '../model/stream.js';

export interface DeltaTailStream {
  deltaTails: TurnDeltaTail[];
  setDeltaTails: Dispatch<SetStateAction<TurnDeltaTail[]>>;
  resetDeltaTails: () => void;
  retireTurnDeltaTails: (execTurnId?: string | null) => void;
  seedDeltaTails: (forConversationId: string) => void;
  consumeDeltaEvent: (
    event: HarnessEventEnvelope,
    forConversationId: string,
    isCancelled: () => boolean,
  ) => boolean;
}

/**
 * Coalesces every answer or reasoning delta arriving within a frame into a single
 * animation-frame commit aligned with paint and live-tail scroll.
 */
export function useDeltaTailStream(
  conversationId: string,
  itemsRef: MutableRefObject<HarnessLedgerItem[]>,
): DeltaTailStream {
  const [deltaTails, setDeltaTails] = useState<TurnDeltaTail[]>(() => readLiveTailBuffer(conversationId));
  const pendingDeltasRef = useRef<DeltaFragment[]>([]);
  const commitHandleRef = useRef<number | null>(null);
  const activeConversationRef = useRef(conversationId);
  activeConversationRef.current = conversationId;

  const cancelPendingCommit = useCallback((): void => {
    if (commitHandleRef.current !== null) {
      window.cancelAnimationFrame(commitHandleRef.current);
      commitHandleRef.current = null;
    }
    pendingDeltasRef.current = [];
  }, []);

  const resetDeltaTails = useCallback((): void => {
    cancelPendingCommit();
    setDeltaTails([]);
  }, [cancelPendingCommit]);

  const retireTurnDeltaTails = useCallback((execTurnId?: string | null): void => {
    if (!execTurnId) {
      resetDeltaTails();
      return;
    }
    if (pendingDeltasRef.current.length > 0) {
      pendingDeltasRef.current = pendingDeltasRef.current.filter((fragment) => fragment.execTurnId !== execTurnId);
      if (pendingDeltasRef.current.length === 0 && commitHandleRef.current !== null) {
        window.cancelAnimationFrame(commitHandleRef.current);
        commitHandleRef.current = null;
      }
    }
    setDeltaTails((current) => (
      current.some((tail) => tail.execTurnId === execTurnId)
        ? current.filter((tail) => tail.execTurnId !== execTurnId)
        : current
    ));
  }, [resetDeltaTails]);

  const seedDeltaTails = useCallback((forConversationId: string): void => {
    cancelPendingCommit();
    setDeltaTails(readLiveTailBuffer(forConversationId));
  }, [cancelPendingCommit]);

  useEffect(() => retainLiveTailOwner(), []);

  useEffect(() => () => {
    cancelPendingCommit();
  }, [conversationId, cancelPendingCommit]);

  const consumeDeltaEvent = useCallback(
    (
      event: HarnessEventEnvelope,
      forConversationId: string,
      isCancelled: () => boolean,
    ): boolean => {
      const delta = eventDeltaFragment(event);
      if (!delta) return false;
      if (isCancelled() || forConversationId !== activeConversationRef.current) return true;
      pendingDeltasRef.current.push(delta);
      if (commitHandleRef.current === null) {
        commitHandleRef.current = window.requestAnimationFrame(() => {
          commitHandleRef.current = null;
          const batch = pendingDeltasRef.current;
          if (batch.length === 0) return;
          pendingDeltasRef.current = [];
          if (isCancelled() || forConversationId !== activeConversationRef.current) return;
          setDeltaTails((current) => applyDeltaFragments(
            current,
            forConversationId,
            batch,
            (fragment) => newestAssistantSequence(itemsRef.current, fragment.execTurnId),
          ));
        });
      }
      return true;
    },
    [itemsRef],
  );

  return { deltaTails, setDeltaTails, resetDeltaTails, retireTurnDeltaTails, seedDeltaTails, consumeDeltaEvent };
}
