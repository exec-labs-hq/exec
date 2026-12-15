import { useEffect, useRef, useState, type MutableRefObject } from 'react';

import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type { HarnessLedgerItem, HarnessLedgerTurn, HarnessSubagentTask } from '../../../../entities/harness/model/ledger.js';
import { onHarnessEvent, onHarnessPersistenceFailure, onHarnessResynchronise } from '../../../../platform/tauri/harness/events.js';
import { on } from '../../../../platform/tauri/events.js';
import { getHarnessConversationPageBefore, getHarnessConversationSnapshot } from '../../../../platform/tauri/harness/snapshots.js';
import { lastHarnessLedgerSequence, mergeHarnessLedgerItems, mergeHarnessLedgerTurns } from '../model/ledger.js';
import { useDeltaTailStream } from './useDeltaTailStream.js';
import { clearConversationLiveTailBuffer, recordLiveTailEvent } from '../model/live-tail-buffer.js';
import { newestAssistantSequence } from '../model/stream.js';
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
  const [incompleteTurns, setIncompleteTurns] = useState<Set<string>>(() => new Set());
  const [persistenceFailure, setPersistenceFailure] = useState<PersistenceFault | null>(null);
  const [pendingItems, setPendingItems] = useState<HarnessLedgerItem[]>([]);
  const lastSequence = useRef(0);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const {
    deltaTails,
    setDeltaTails,
    resetDeltaTails,
    retireTurnDeltaTails,
    seedDeltaTails,
    consumeDeltaEvent,
  } = useDeltaTailStream(conversationId, itemsRef);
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
    seedDeltaTails(conversationId);
    setIncompleteTurns(new Set());
    setPersistenceFailure(null);
    setPendingItems([]);
    lastSequence.current = lastHarnessLedgerSequence(initial?.items ?? [], 0);

    let refreshing = false;
    let refreshQueued = false;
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
          if (atLatestRef.current && snapshot.binding.state !== 'working' && !refreshQueued) {
            clearConversationLiveTailBuffer(conversationId);
            resetDeltaTails();
          }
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
          setHarnessId(snapshot.binding.harnessId);
          const nextSequence = lastHarnessLedgerSequence(snapshot.items, lastSequence.current);
          hasMore = nextSequence > lastSequence.current && nextSequence < snapshot.binding.lastSequence;
          lastSequence.current = nextSequence;
          setState(snapshot.binding.state);
          notifyStateChange(snapshot.binding.state);
          if (atLatestRef.current && snapshot.binding.state !== 'working' && !refreshQueued) {
            clearConversationLiveTailBuffer(conversationId);
            resetDeltaTails();
          }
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
          if (atLatestRef.current && tail.binding.state !== 'working' && !refreshQueued) {
            clearConversationLiveTailBuffer(conversationId);
            resetDeltaTails();
          }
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
    const stops: Array<() => void> = [];
    const track = (pending: Promise<() => void>): void => {
      void pending.then((stop) => { if (cancelled) stop(); else stops.push(stop); }, () => undefined);
    };
    track(onHarnessEvent((event) => {
      recordLiveTailEvent(
        event,
        event.sessionId === conversationId
          ? (fragment) => newestAssistantSequence(itemsRef.current, fragment.execTurnId)
          : undefined,
      );
      if (event.sessionId !== conversationId) return;
      if (consumeDeltaEvent(event, conversationId, () => cancelled)) return;
      if (!cancelled && atLatestRef.current && event.event.kind === 'turn' && event.event.status !== 'started') {
        retireTurnDeltaTails(event.execTurnId);
      }
      scheduleRefresh();
    }));
    track(onHarnessResynchronise((sessionId) => {
      if (sessionId === conversationId) scheduleRefresh();
    }));
    // Events are not replayed to a restarted engine; re-read durable state once healthy again.
    track(on('service:health', (health) => {
      if (health.service === 'core' && health.state === 'healthy') scheduleRefresh();
    }));
    track(onHarnessPersistenceFailure((failure) => {
      if (failure.conversationId !== conversationId) return;
      if (failure.execTurnId) setIncompleteTurns((current) => new Set(current).add(failure.execTurnId!));
      setPersistenceFailure((current) => retainPersistenceFault(current, { scope: failure.scope, turnId: failure.execTurnId }));
      if (failure.scope !== 'turn') {
        setState('failed');
        notifyStateChange('quarantined');
      }
      scheduleRefresh();
    }));
    return () => {
      cancelled = true;
      retryLoadRef.current = () => {};
      for (const stop of stops) stop();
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
