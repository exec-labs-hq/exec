import { useEffect, useMemo, useRef, useState } from 'react';

import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import { getHarnessConversationPageBefore } from '../../../../platform/tauri/harness/snapshots.js';
import { mergeHarnessLedgerItems, mergeHarnessLedgerTurns } from '../model/ledger.js';
import { pendingHarnessDecisions } from '../model/harness-decisions.js';
import { buildHarnessTranscript, transcriptEntryKey } from '../model/harness-transcript/public.js';
import type { HarnessThreadViewProps } from '../model/harness-thread-view.js';
import { visibleDeltaTails } from '../model/stream.js';
import { presentBlock } from '../model/tool-presentation.js';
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
  scrollToBottom = liveTail.scrollToBottom;
  const actions = useTranscriptActions({
    conversationId,
    onOpenOutput,
    onReconnect,
    setIncompleteTurns: sync.setIncompleteTurns,
    setPersistenceFault: sync.setPersistenceFault,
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
    () => visibleDeltaTails(sync.deltaTails, sync.items, conversationId),
    [conversationId, sync.deltaTails, sync.items],
  );

  useEffect(() => {
    if (visibleTails.length !== sync.deltaTails.length) sync.setDeltaTails(visibleTails);
  }, [sync.deltaTails, sync.setDeltaTails, visibleTails]);

  const decisions = useMemo(
    () => pendingHarnessDecisions(sync.items)
      .filter((decision) => !actions.answeredRequests.has(decision.request.nativeRequestId)),
    [actions.answeredRequests, sync.items],
  );
  const decisionsByItemId = useMemo(
    () => new Map(decisions.map((decision) => [decision.itemId, decision])),
    [decisions],
  );
  const timeline = useMemo(
    () => buildHarnessTranscript(sync.items, sync.turns),
    [sync.items, sync.turns],
  );
  const lastTranscriptEntry = timeline.at(-1);
  const markers = useTaskMarkers({
    conversationId,
    currentTask,
    lastEntryKey: lastTranscriptEntry ? transcriptEntryKey(lastTranscriptEntry) : null,
  });
  const openOutputBlock = onOpenOutput
    ? (block: HarnessContentBlock, title: string): void => {
      const presented = presentBlock(block);
      onOpenOutput({
        blockId: block.id,
        title,
        body: presented.body,
        artifactId: presented.artifactId,
        mediaType: block.mediaType,
        byteCount: block.byteCount,
      });
    }
    : undefined;
  const oldestSequence = sync.items.at(0)?.sequence ?? null;
  const hasOlder = oldestSequence !== null && oldestSequence > 1;
  const loadOlder = async (): Promise<void> => {
    if (!hasOlder || loadingOlder || oldestSequence === null) return;
    const scroller = liveTail.scrollRef.current;
    const previousHeight = scroller?.scrollHeight ?? 0;
    setLoadingOlder(true);
    try {
      const page = await getHarnessConversationPageBefore(conversationId, oldestSequence);
      sync.setItems((current) => mergeHarnessLedgerItems(current, page.items));
      sync.setTurns((current) => mergeHarnessLedgerTurns(current, page.turns));
      window.requestAnimationFrame(() => {
        if (scroller) scroller.scrollTop += scroller.scrollHeight - previousHeight;
      });
    } catch {
      sync.setError('Could not load earlier conversation history. Try again.');
    } finally {
      setLoadingOlder(false);
    }
  };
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
    jumpToLatest,
    loadOlder,
    ...sync,
  };
}
