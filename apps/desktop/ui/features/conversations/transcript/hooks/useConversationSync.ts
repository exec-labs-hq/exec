import { useEffect, useRef, useState, type MutableRefObject } from 'react';

import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type {
  HarnessLedgerItem,
  HarnessLedgerTurn,
  HarnessSubagentTask,
} from '../../../../entities/harness/model/ledger.js';
import {
  onHarnessEvent,
  onHarnessPersistenceFailure,
  onHarnessResynchronise,
} from '../../../../platform/tauri/harness/events.js';
import { on } from '../../../../platform/tauri/events.js';
import {
  getHarnessConversationPageBefore,
  getHarnessConversationSnapshot,
} from '../../../../platform/tauri/harness/snapshots.js';
import {
  lastHarnessLedgerSequence,
  mergeHarnessLedgerItems,
  mergeHarnessLedgerTurns,
} from '../model/ledger.js';
import {
  applyDeltaFragments,
  eventDeltaFragment,
  newestAssistantSequence,
  type DeltaFragment,
  type TurnDeltaTail,
} from '../model/stream.js';
import { snapshotForConversationCache } from '../model/snapshot.js';
import { retainPersistenceFault, type PersistenceFault } from '../model/current-recovery.js';
import { useFinalizingConversationRefresh } from './useFinalizingConversationRefresh.js';

interface ConversationSyncOptions {
  conversationId: string;
  atLatestRef: MutableRefObject<boolean>;
  initialSnapshot?: HarnessConversationSnapshot;
  onStateChange?: (state: string) => void;
  onSnapshotLoaded?: (snapshot: HarnessConversationSnapshot) => void;
  onInitialSnapshotLoaded?: () => void;
}

export function useConversationSync({
  conversationId,
  atLatestRef,
  initialSnapshot,
  onStateChange,
  onSnapshotLoaded,
  onInitialSnapshotLoaded,
}: ConversationSyncOptions) {
  const seed = initialSnapshot?.binding.id === conversationId ? initialSnapshot : undefined;
  const [items, setItems] = useState<HarnessLedgerItem[]>(() => seed?.items ?? []);
  const [turns, setTurns] = useState<HarnessLedgerTurn[]>(() => seed?.turns ?? []);
  const [subagentTasks, setSubagentTasks] = useState<HarnessSubagentTask[]>(() => seed?.tasks ?? []);
  const [state, setState] = useState(() => seed?.binding.state ?? (conversationId ? 'idle' : 'creating'));
  // The parent's coding agent. Stable for the conversation, and the icon a
  // native sub-agent inherits since it runs inside this same agent.
  const [harnessId, setHarnessId] = useState<string | null>(() => seed?.binding.harnessId ?? null);
  const [initialLoading, setInitialLoading] = useState(() => !seed && Boolean(conversationId));
  const [error, setError] = useState<string | null>(null);
  const [conversationUnavailable, setConversationUnavailable] = useState(false);
  const retryLoadRef = useRef<() => void>(() => {});
  const [deltaTails, setDeltaTails] = useState<TurnDeltaTail[]>([]);
  const pendingDeltasRef = useRef<DeltaFragment[]>([]);
  const [incompleteTurns, setIncompleteTurns] = useState<Set<string>>(() => new Set());
  const [persistenceFailure, setPersistenceFailure] = useState<PersistenceFault | null>(null);
  const [pendingItems, setPendingItems] = useState<HarnessLedgerItem[]>([]);
  const lastSequence = useRef(0);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const subagentTasksRef = useRef(subagentTasks);
  subagentTasksRef.current = subagentTasks;
  const stateRef = useRef(state);
  stateRef.current = state;
  const initialSnapshotRef = useRef(initialSnapshot);
  initialSnapshotRef.current = initialSnapshot;
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;
  const onSnapshotLoadedRef = useRef(onSnapshotLoaded);
  onSnapshotLoadedRef.current = onSnapshotLoaded;
  const notifyStateChange = (nextState: string): void => onStateChangeRef.current?.(nextState);

  useEffect(() => {
    let cancelled = false;
    const initial = initialSnapshot?.binding.id === conversationId ? initialSnapshot : undefined;
    setItems(initial?.items ?? []);
    setTurns(initial?.turns ?? []);
    setSubagentTasks(initial?.tasks ?? []);
    const nextState = initial?.binding.state ?? (conversationId ? 'idle' : 'creating');
    setState(nextState);
    notifyStateChange(nextState);
    setInitialLoading(!initial && Boolean(conversationId));
    setError(null);
    setConversationUnavailable(false);
    setDeltaTails([]);
    setIncompleteTurns(new Set());
    setPersistenceFailure(null);
    setPendingItems([]);
    lastSequence.current = lastHarnessLedgerSequence(initial?.items ?? [], 0);

    let refreshing = false;
    let refreshQueued = false;
    let deltaCommitHandle: number | null = null;
    const refresh = async (): Promise<void> => {
      try {
        if (lastSequence.current === 0 && itemsRef.current.length === 0) {
          const snapshot = await getHarnessConversationPageBefore(conversationId, null);
          if (cancelled) return;
          setItems(snapshot.items);
          setTurns(snapshot.turns);
          setSubagentTasks(snapshot.tasks ?? []);
          setHarnessId(snapshot.binding.harnessId);
          lastSequence.current = lastHarnessLedgerSequence(snapshot.items, 0);
          setState(snapshot.binding.state);
          notifyStateChange(snapshot.binding.state);
          setInitialLoading(false);
          setError(null);
          onSnapshotLoaded?.(snapshot);
          onInitialSnapshotLoaded?.();
          return;
        }
        setInitialLoading(false);
        let hasMore = true;
        while (hasMore && !cancelled) {
          const snapshot = await getHarnessConversationSnapshot(conversationId, lastSequence.current);
          if (cancelled) return;
          if (atLatestRef.current) {
            setItems((current) => mergeHarnessLedgerItems(current, snapshot.items));
            setTurns((current) => mergeHarnessLedgerTurns(current, snapshot.turns));
          } else {
            setPendingItems((current) => mergeHarnessLedgerItems(current, snapshot.items));
            setTurns((current) => mergeHarnessLedgerTurns(current, snapshot.turns));
          }
          setSubagentTasks(snapshot.tasks ?? []);
          const nextSequence = lastHarnessLedgerSequence(snapshot.items, lastSequence.current);
          hasMore = nextSequence > lastSequence.current && nextSequence < snapshot.binding.lastSequence;
          lastSequence.current = nextSequence;
          setState(snapshot.binding.state);
          notifyStateChange(snapshot.binding.state);
        }
        if (!cancelled) {
          const tail = await getHarnessConversationPageBefore(conversationId, null);
          if (cancelled) return;
          if (atLatestRef.current) {
            setItems((current) => mergeHarnessLedgerItems(current, tail.items));
            setTurns((current) => mergeHarnessLedgerTurns(current, tail.turns));
          } else {
            const visibleIds = new Set(itemsRef.current.map((item) => item.id));
            const replacements = tail.items.filter((item) => visibleIds.has(item.id));
            const additions = tail.items.filter((item) => !visibleIds.has(item.id));
            setItems((current) => mergeHarnessLedgerItems(current, replacements));
            setPendingItems((current) => mergeHarnessLedgerItems(current, additions));
            setTurns((current) => mergeHarnessLedgerTurns(current, tail.turns));
          }
          setSubagentTasks(tail.tasks ?? []);
          setError(null);
        }
      } catch (reason) {
        if (cancelled) return;
        const unavailable = typeof reason === 'object' && reason !== null
          && 'code' in reason && reason.code === 'conversation_unavailable';
        setConversationUnavailable(unavailable);
        setInitialLoading(false);
        setError(unavailable ? 'This conversation is no longer available.'
          : 'Could not load this coding conversation. Try again.');
      }
    };
    const scheduleRefresh = (): void => {
      if (refreshing) {
        refreshQueued = true;
        return;
      }
      refreshing = true;
      void refresh().finally(() => {
        refreshing = false;
        if (refreshQueued && !cancelled) {
          refreshQueued = false;
          scheduleRefresh();
        }
      });
    };
    retryLoadRef.current = scheduleRefresh;
    scheduleRefresh();
    const commitDeltas = (): void => {
      deltaCommitHandle = null;
      const batch = pendingDeltasRef.current;
      if (batch.length === 0) return;
      pendingDeltasRef.current = [];
      if (cancelled) return;
      setDeltaTails((current) => applyDeltaFragments(
        current,
        conversationId,
        batch,
        (fragment) => newestAssistantSequence(itemsRef.current, fragment.execTurnId),
      ));
    };
    // Coalesce every token that arrives within a frame into a single commit,
    // aligned to paint. The live-tail scroll also runs on the animation frame,
    // so the text growth and the follow-scroll happen together - one smooth
    // step per frame instead of two competing timer- and frame-driven updates.
    const scheduleDeltaCommit = (): void => {
      if (deltaCommitHandle !== null) return;
      deltaCommitHandle = window.requestAnimationFrame(commitDeltas);
    };
    let unlisten: (() => void) | undefined;
    let unlistenResynchronise: (() => void) | undefined;
    let unlistenPersistenceFailure: (() => void) | undefined;
    let unlistenCoreHealth: (() => void) | undefined;
    void onHarnessEvent((event) => {
      if (event.sessionId !== conversationId) return;
      const delta = eventDeltaFragment(event);
      if (delta) {
        pendingDeltasRef.current.push(delta);
        scheduleDeltaCommit();
        return;
      }
      scheduleRefresh();
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    });
    void onHarnessResynchronise((sessionId) => {
      if (sessionId === conversationId) scheduleRefresh();
    }).then((stop) => {
      if (cancelled) stop();
      else unlistenResynchronise = stop;
    });
    // Events are not replayed to a restarted engine, so a turn that ended while the engine was
    // down would otherwise keep showing as working. Once the engine is healthy again, re-read the
    // durable conversation. The refresh is incremental and coalesced, so a spurious one is cheap.
    void on('service:health', (health) => {
      if (health.service === 'core' && health.state === 'healthy') scheduleRefresh();
    }).then((stop) => {
      if (cancelled) stop();
      else unlistenCoreHealth = stop;
    });
    void onHarnessPersistenceFailure((failure) => {
      if (failure.conversationId !== conversationId) return;
      const failedTurnId = failure.execTurnId;
      if (failedTurnId) setIncompleteTurns((current) => new Set(current).add(failedTurnId));
      setPersistenceFailure(current => retainPersistenceFault(current, { scope: failure.scope, turnId: failedTurnId }));
      if (failure.scope !== 'turn') {
        setState('failed');
        notifyStateChange('quarantined');
      }
      scheduleRefresh();
    }).then((stop) => {
      if (cancelled) stop();
      else unlistenPersistenceFailure = stop;
    });
    return () => {
      cancelled = true;
      retryLoadRef.current = () => {};
      if (deltaCommitHandle !== null) window.cancelAnimationFrame(deltaCommitHandle);
      pendingDeltasRef.current = [];
      unlisten?.();
      unlistenResynchronise?.();
      unlistenCoreHealth?.();
      unlistenPersistenceFailure?.();
      if (conversationId && (itemsRef.current.length > 0 || subagentTasksRef.current.length > 0)) {
        onSnapshotLoadedRef.current?.(snapshotForConversationCache(
          initialSnapshotRef.current,
          conversationId,
          stateRef.current,
          lastSequence.current,
          itemsRef.current,
          turnsRef.current,
          subagentTasksRef.current,
        ));
      }
    };
  }, [conversationId]);

  useFinalizingConversationRefresh(conversationId, turns, (nextItems, nextTurns) => {
    setItems(current => mergeHarnessLedgerItems(current, nextItems));
    setTurns(current => mergeHarnessLedgerTurns(current, nextTurns));
  });

  return {
    items,
    setItems,
    turns,
    setTurns,
    subagentTasks,
    setSubagentTasks,
    harnessId,
    state,
    setState,
    initialLoading,
    error,
    setError,
    conversationUnavailable: error !== null && conversationUnavailable,
    retryLoad: () => retryLoadRef.current(),
    deltaTails,
    setDeltaTails,
    incompleteTurns,
    setIncompleteTurns,
    persistenceFailure,
    persistenceFault: persistenceFailure !== null,
    persistenceFaultScope: persistenceFailure?.scope ?? null,
    clearPersistenceFault: () => setPersistenceFailure(null),
    pendingItems,
    setPendingItems,
    notifyStateChange,
  };
}
