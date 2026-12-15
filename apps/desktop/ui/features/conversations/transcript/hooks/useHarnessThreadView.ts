import type { OutputContentPart } from '../../../../entities/workspace-tab/model/output-content.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import { showErrorToast } from '../../../../components/toast.js';
import { getHarnessConversationPageBefore } from '../../../../platform/tauri/harness/snapshots.js';
import { latestTurnStartedAt, mergeHarnessLedgerItems, mergeHarnessLedgerTurns } from '../model/ledger.js';
import {
  optimisticSettledDecision,
  pendingHarnessDecisions,
  settledHarnessDecisions,
  type SettledHarnessDecision,
} from '../model/harness-decisions.js';
import { buildHarnessTranscript, transcriptEntryKey } from '../model/harness-transcript/public.js';
import type { HarnessThreadViewProps } from '../model/harness-thread-view.js';
import { visibleDeltaTails } from '../model/stream.js';
import { presentBlock } from '../model/tool-presentation.js';
import { useFlushPendingAtLatest } from './useFlushPendingAtLatest.js';
import { useCompletionSummary } from './useCompletionSummary.js';
import { useConversationSync } from './useConversationSync.js';
import { useTaskMarkers } from './useTaskMarkers.js';
import { useTranscriptActions } from './useTranscriptActions.js';
import { useTranscriptLiveTail } from './useTranscriptLiveTail.js';

/** Coordinates durable transcript data, recovery, and scroll state for its pure views. */
export function useHarnessThreadView({
  conversationId,
  initialSnapshot,
  onOpenOutput,
  onReconnect,
  onSnapshotLoaded,
  onStateChange,
  currentTask = null,
  worktreePath,
}: HarnessThreadViewProps) {
  const [loadingOlder, setLoadingOlder] = useState(false);
  const olderRequestEpoch = useRef(0);
  const olderAnchor = useRef<{ scroller: HTMLDivElement; height: number; epoch: number } | null>(null);
  useLayoutEffect(() => {
    olderRequestEpoch.current += 1;
    olderAnchor.current = null;
    setLoadingOlder(false);
    return () => {
      olderRequestEpoch.current += 1;
      olderAnchor.current = null;
    };
  }, [conversationId]);
  const atLatestRef = useRef(true);
  let scrollToBottom: (behavior?: ScrollBehavior) => void = () => undefined;
  const sync = useConversationSync({
    conversationId,
    atLatestRef,
    initialSnapshot,
    onStateChange,
    onSnapshotLoaded,
    onInitialSnapshotLoaded: () => scrollToBottom('instant'),
  });
  const streamedLength = sync.deltaTails.reduce((total, tail) => total + tail.text.length, 0);
  const liveTail = useTranscriptLiveTail({
    conversationId,
    atLatestRef,
    itemCount: sync.items.length,
    streamedLength,
  });
  useLayoutEffect(() => {
    const anchor = olderAnchor.current;
    if (!anchor) return;
    olderAnchor.current = null;
    if (anchor.epoch === olderRequestEpoch.current && anchor.scroller === liveTail.scrollRef.current) {
      // React must commit the prepended rows before their height can preserve the reader's position.
      anchor.scroller.scrollTop += anchor.scroller.scrollHeight - anchor.height;
    }
  }, [sync.items, conversationId]);
  scrollToBottom = liveTail.scrollToBottom;
  const actions = useTranscriptActions({
    conversationId,
    onOpenOutput,
    onReconnect,
    setIncompleteTurns: sync.setIncompleteTurns,
    clearPersistenceFault: sync.clearPersistenceFault,
    setError: sync.setError,
    setState: sync.setState,
    notifyStateChange: sync.notifyStateChange,
  });
  const { completionSummary, latestCompletedTurn } = useCompletionSummary({
    conversationId,
    worktreePath,
    turns: sync.turns,
    atLatestRef,
    scrollToBottom: liveTail.scrollToBottom,
  });
  const visibleTails = useMemo(
    () => visibleDeltaTails(sync.deltaTails, sync.items, conversationId, sync.turns),
    [conversationId, sync.deltaTails, sync.items, sync.turns],
  );

  useEffect(() => {
    if (visibleTails.length !== sync.deltaTails.length) sync.setDeltaTails(visibleTails);
  }, [sync.deltaTails, sync.setDeltaTails, visibleTails]);

  const pendingRaw = useMemo(() => pendingHarnessDecisions(sync.items), [sync.items]);
  const decisions = useMemo(
    () => pendingRaw.filter((decision) => !actions.answeredRequests.has(decision.request.nativeRequestId)),
    [actions.answeredRequests, pendingRaw],
  );
  const decisionsByItemId = useMemo(
    () => new Map(decisions.map((decision) => [decision.itemId, decision])),
    [decisions],
  );
  // Answered decisions render as durable receipts drawn from the ledger. A
  // decision answered this session whose response has not synced yet is bridged
  // by an optimistic receipt so the card never blinks out before it settles.
  const settledByItemId = useMemo(() => {
    const map = new Map<string, SettledHarnessDecision>();
    for (const settled of settledHarnessDecisions(sync.items)) map.set(settled.itemId, settled);
    for (const decision of pendingRaw) {
      if (actions.answeredRequests.has(decision.request.nativeRequestId) && !map.has(decision.itemId)) {
        map.set(decision.itemId, optimisticSettledDecision(decision));
      }
    }
    return map;
  }, [actions.answeredRequests, pendingRaw, sync.items]);
  const timeline = useMemo(
    () => buildHarnessTranscript(sync.items, sync.turns),
    [sync.items, sync.turns],
  );
  // A person scrolled away from the latest keeps new items pending, so the turn's item may be there.
  const workingSince = useMemo(
    () => latestTurnStartedAt(sync.turns, sync.items) ?? latestTurnStartedAt(sync.turns, sync.pendingItems),
    [sync.items, sync.pendingItems, sync.turns],
  );
  const lastTranscriptEntry = timeline.at(-1);
  const markers = useTaskMarkers({
    conversationId,
    currentTask,
    lastEntryKey: lastTranscriptEntry ? transcriptEntryKey(lastTranscriptEntry) : null,
  });
  const openOutputBlock = useMemo(
    () => onOpenOutput
      ? (block: HarnessContentBlock, title: string, body?: string | null,
        parts?: readonly OutputContentPart[]): void => {
        const presented = presentBlock(block);
        onOpenOutput({
          blockId: block.id,
          title,
          body: body === undefined ? presented.body : body,
          artifactId: parts ? null : presented.artifactId,
          mediaType: parts ? 'text/plain' : block.mediaType,
          byteCount: parts ? null : block.byteCount,
          ...(parts ? { parts } : {}),
        });
      }
      : undefined,
    [onOpenOutput],
  );
  const oldestSequence = sync.items.at(0)?.sequence ?? null;
  const hasOlder = oldestSequence !== null && oldestSequence > 1;
  const loadOlder = async (): Promise<void> => {
    if (!hasOlder || loadingOlder || oldestSequence === null) return;
    const epoch = ++olderRequestEpoch.current;
    setLoadingOlder(true);
    try {
      const page = await getHarnessConversationPageBefore(conversationId, oldestSequence);
      if (epoch !== olderRequestEpoch.current) return;
      const scroller = liveTail.scrollRef.current;
      olderAnchor.current = scroller && page.items.length > 0
        ? { scroller, height: scroller.scrollHeight, epoch } : null;
      sync.setItems((current) => mergeHarnessLedgerItems(current, page.items));
      sync.setTurns((current) => mergeHarnessLedgerTurns(current, page.turns));
      sync.setSubagentTasks(page.tasks ?? []);
    } catch {
      if (epoch === olderRequestEpoch.current) {
        showErrorToast('Could not load earlier conversation history. Try again.', 'transcript:older');
      }
    } finally {
      if (epoch === olderRequestEpoch.current) setLoadingOlder(false);
    }
  };
  useFlushPendingAtLatest({
    isAtLatest: liveTail.isAtLatest,
    pendingItems: sync.pendingItems,
    setItems: sync.setItems,
    setPendingItems: sync.setPendingItems,
  });
  const jumpToLatest = (): void => {
    sync.setItems((current) => mergeHarnessLedgerItems(current, sync.pendingItems));
    sync.setPendingItems([]);
    liveTail.markAtLatest();
    liveTail.scrollToBottom('instant');
  };

  return {
    actions,
    completionSummary,
    decisionsByItemId,
    settledByItemId,
    hasOlder,
    isAtLatest: liveTail.isAtLatest,
    latestCompletedTurn,
    leadingMarkers: markers.leadingMarkers,
    liveTail,
    loadingOlder,
    markersAfterEntry: markers.markersAfterEntry,
    openOutputBlock,
    timeline,
    visibleTails,
    workingSince,
    jumpToLatest,
    loadOlder,
    ...sync,
  };
}
