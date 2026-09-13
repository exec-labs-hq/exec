import { useEffect, useMemo, useRef, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import type {
  HarnessEventEnvelope,
  MessageDeltaEvent,
} from '../../../../packages/core/src/harness-host/protocol.js';
import {
  getHarnessConversationSnapshot,
  getHarnessConversationPageBefore,
  getHarnessItemContentBlocks,
  getGitStatus,
  onHarnessEvent,
  onHarnessPersistenceFailure,
  onHarnessResynchronise,
  openHarnessArtifactLocal,
  respondToHarnessRequest,
  readHarnessArtifactRange,
  readWorkspaceFile,
  getHarnessItemArtifacts,
  saveHarnessArtifactCopy,
  type HarnessConversationSnapshot,
  type HarnessContentBlock,
  type HarnessLedgerItem,
  type HarnessLedgerTurn,
} from '../shared/ipc.js';
import { pendingHarnessDecisions } from './harness-decisions.js';
import { surfaceBottomInset } from './editor/composer-clearance.js';
import {
  buildHarnessTranscript,
  artifactFileName,
  artifactPresentation,
  applyDeltaFragments,
  visibleDeltaTails,
  type DeltaFragment,
  genericContentFallback,
  harnessErrorMessage,
  newestAssistantSequence,
  nextTranscriptLiveTailState,
  parseHarnessActivity,
  formatTurnOutcome,
  transcriptEntryKey,
  turnOutcome,
  type TurnDeltaTail,
} from './harness-transcript.js';
import type { PlanWorkTask } from '../shared/plan-types.js';
import { TaskCompletionSummary } from './TaskCompletionSummary.js';
import {
  latestCompletedTurnId,
  summarizeWorkspaceChanges,
  type WorkspaceChangeSummary,
} from './task-completion-summary.js';
import {
  ThreadApprovalRequest,
  ThreadAssistantMessage,
  ThreadLoadingIndicator,
  ThreadQuestionRequest,
} from './turnlog/ThreadPrimitives.js';
import { ToolCallRow } from './turnlog/ToolCallRow.js';
import {
  decodeBase64Text,
  isHiddenBlock,
  presentBlock,
  toolChipText,
} from './turnlog/tool-presentation.js';
import { parseMessageAttachments, utf8ByteLength, type ParsedAttachment } from './prompt-attachments.js';
import { AttachmentCard } from './turnlog/AttachmentCard.js';
import { LoadingIndicator } from '../shared/LoadingIndicator.js';
import { ThreadTranscriptSkeleton } from '../shared/skeletons/index.js';

function appendItems(current: HarnessLedgerItem[], next: HarnessLedgerItem[]): HarnessLedgerItem[] {
  if (next.length === 0) return current;
  const merged = new Map(current.map((item) => [item.id, item]));
  for (const item of next) merged.set(item.id, item);
  return [...merged.values()].sort((left, right) => left.sequence - right.sequence);
}

function mergeTurns(current: HarnessLedgerTurn[], next: HarnessLedgerTurn[]): HarnessLedgerTurn[] {
  const merged = new Map(current.map((turn) => [turn.id, turn]));
  for (const turn of next) merged.set(turn.id, turn);
  return [...merged.values()].sort((left, right) => left.ordinal - right.ordinal);
}

function lastLoadedSequence(items: HarnessLedgerItem[], fallback: number): number {
  return items.reduce((maximum, item) => Math.max(maximum, item.sequence), fallback);
}

interface WorktreeCompletionSummary {
  conversationId: string;
  worktreePath: string;
  turnId: string;
  summary: WorkspaceChangeSummary | null;
}

/**
 * How often streamed text is committed to React state.
 *
 * One render per fragment is one render per network chunk, and each render
 * re-reconciles the whole transcript. A timer rather than an animation frame so
 * a conversation in a hidden window still settles instead of holding fragments
 * until someone looks at it.
 */
const DELTA_COMMIT_MS = 16;

function eventMessageDelta(event: HarnessEventEnvelope): DeltaFragment | null {
  if (event.event.kind !== 'message_delta' || !event.execTurnId) return null;
  const delta = event.event as MessageDeltaEvent;
  // The item id is what ties this text to the record that will replace it. A
  // turn can hold several assistant messages, so text keyed only by turn merges
  // two answers into one.
  return { execTurnId: event.execTurnId, itemId: delta.itemId, text: delta.text };
}

function GenericContentBlocks({ item }: { item: HarnessLedgerItem }): React.JSX.Element | null {
  const [blocks, setBlocks] = useState(item.contentBlocks);
  const [hasMore, setHasMore] = useState(item.contentBlocksTruncated);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setBlocks(item.contentBlocks);
    setHasMore(item.contentBlocksTruncated);
    setLoadFailed(false);
  }, [item.id, item.contentBlocks, item.contentBlocksTruncated]);

  if (blocks.length === 0 && !hasMore) return null;
  const loadMore = async (): Promise<void> => {
    if (loading || !hasMore) return;
    setLoading(true);
    setLoadFailed(false);
    try {
      const page = await getHarnessItemContentBlocks(
        item.id,
        blocks.at(-1)?.ordinal ?? -1,
      );
      setBlocks((current) => [...current, ...page.blocks]);
      setHasMore(page.hasMore);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  };
  // The primary renderer already shows the item's own text. Repeating it as a
  // block is what printed every assistant reply twice.
  const visible = blocks.filter((block) => !isHiddenBlock(block));
  if (visible.length === 0 && !hasMore) return null;
  return (
    <div className="flex w-full min-w-0 max-w-full flex-col gap-1">
      {visible.map((block) => {
        const fallback = genericContentFallback(block);
        if (block.storage.kind === 'artifact') {
          return (
            <LargeOutputBlock
              key={block.id}
              artifactId={block.storage.artifactId}
              label={fallback.label}
              mediaType={block.mediaType}
              byteCount={block.byteCount}
              complete={block.complete}
            />
          );
        }
        const presented = presentBlock(block);
        return (
          <details key={block.id} className="group border-l border-border py-0.5 pl-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {/* The raw semantic type is support data, never user copy. */}
              <span className="type-caption font-medium text-foreground" title={presented.semanticType}>
                {presented.title}
              </span>
              {!fallback.complete && <span className="type-hint normal-case tracking-normal text-muted-foreground">Partial</span>}
            </summary>
            {presented.lines.length > 0 && (
              <div className="mt-0.5 flex flex-col gap-0.5">
                {presented.lines.map((line, index) => (
                  <span
                    key={`${index}:${line.text}`}
                    className={`truncate ${presented.monospace ? 'type-mono' : 'type-caption'} text-muted-foreground`}
                  >
                    {line.text === '' ? '\u00a0' : line.text}
                  </span>
                ))}
              </div>
            )}
            {fallback.metadataKeys.length > 0 && (
              <p className="type-hint normal-case tracking-normal text-muted-foreground">
                Metadata: {fallback.metadataKeys.join(', ')}
              </p>
            )}
            {fallback.localOutput && (
              <p className="type-hint normal-case tracking-normal text-muted-foreground">Local output saved</p>
            )}
          </details>
        );
      })}
      {hasMore && (
        <div className="border-l border-border py-1 pl-3">
          <Button
            label="Load more saved content"
            size="sm"
            variant="ghost"
            isLoading={loading}
            isDisabled={loading}
            onClick={() => { void loadMore(); }}
          />
        </div>
      )}
      {loadFailed && (
        <p className="type-hint border-l border-border py-1 pl-3 normal-case tracking-normal text-muted-foreground">
          Additional saved content could not be loaded.
        </p>
      )}
    </div>
  );
}

const OUTPUT_RANGE_BYTES = 64 * 1024;
const COPY_CONFIRM_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 256 * 1024;

function LargeOutputBlock({
  artifactId,
  label,
  mediaType,
  byteCount,
  complete,
}: {
  artifactId: string;
  label: string;
  mediaType: string | null;
  byteCount: number | null;
  complete: boolean;
}): React.JSX.Element {
  const presentation = artifactPresentation(mediaType);
  const [text, setText] = useState('');
  const [rangeOffset, setRangeOffset] = useState(0);
  const [loadedBytes, setLoadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(byteCount ?? 0);
  const [expanded, setExpanded] = useState(false);
  const [loadingAction, setLoadingAction] = useState<'inspect' | 'copy' | 'open' | 'save' | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [imageSource, setImageSource] = useState<string | null>(null);

  const loadRange = async (offset = rangeOffset): Promise<void> => {
    if (loadingAction || (totalBytes > 0 && offset >= totalBytes)) return;
    setLoadingAction('inspect');
    setLoadError(false);
    try {
      const range = await readHarnessArtifactRange(
        artifactId,
        offset,
        presentation === 'image' ? MAX_IMAGE_PREVIEW_BYTES : OUTPUT_RANGE_BYTES,
      );
      if (presentation === 'image') {
        setImageSource(`data:${mediaType ?? 'application/octet-stream'};base64,${range.dataBase64}`);
      } else {
        setText(decodeBase64Text(range.dataBase64));
      }
      setRangeOffset(range.offset);
      setLoadedBytes(range.byteCount);
      setTotalBytes(range.totalBytes);
      setExpanded(true);
    } catch {
      setLoadError(true);
    } finally {
      setLoadingAction(null);
    }
  };

  const copyText = async (): Promise<void> => {
    if (totalBytes > COPY_CONFIRM_BYTES && !window.confirm('Copy more than 10 MiB of saved output to the clipboard?')) return;
    if (loadingAction) return;
    setLoadingAction('copy');
    setLoadError(false);
    setActionStatus(null);
    try {
      const chunks: string[] = [];
      let offset = 0;
      while (offset < totalBytes) {
        const range = await readHarnessArtifactRange(artifactId, offset, OUTPUT_RANGE_BYTES);
        chunks.push(decodeBase64Text(range.dataBase64));
        if (range.byteCount === 0) break;
        offset += range.byteCount;
      }
      await navigator.clipboard.writeText(chunks.join(''));
      setActionStatus('Copied');
    } catch {
      setLoadError(true);
    } finally {
      setLoadingAction(null);
    }
  };

  const saveCopy = async (): Promise<void> => {
    if (loadingAction) return;
    setLoadingAction('save');
    setLoadError(false);
    setActionStatus(null);
    try {
      const saved = await saveHarnessArtifactCopy(artifactId, artifactFileName(label, mediaType));
      if (saved) setActionStatus('Copy saved');
    } catch {
      setLoadError(true);
    } finally {
      setLoadingAction(null);
    }
  };

  const openLocal = async (): Promise<void> => {
    if (loadingAction) return;
    setLoadingAction('open');
    setLoadError(false);
    try {
      await openHarnessArtifactLocal(artifactId);
    } catch {
      setLoadError(true);
    } finally {
      setLoadingAction(null);
    }
  };

  const canPreviewImage = presentation === 'image'
    && complete
    && totalBytes > 0
    && totalBytes <= MAX_IMAGE_PREVIEW_BYTES;
  const nextOffset = rangeOffset + loadedBytes;
  const loading = loadingAction !== null;

  return (
    <section className="w-full min-w-0 max-w-full border-l border-border py-1 pl-3" aria-label={label}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="type-caption font-medium text-foreground">{label}</p>
        <span className="type-hint normal-case tracking-normal text-muted-foreground">
          {[mediaType, byteCount === null ? null : `${byteCount.toLocaleString()} bytes`, complete ? 'Saved locally' : 'Partial']
            .filter(Boolean)
            .join(' - ')}
        </span>
        {presentation === 'text' && (
          <Button
            label={expanded ? 'Collapse' : 'Inspect'}
            size="sm"
            variant="ghost"
            isLoading={loadingAction === 'inspect'}
            isDisabled={loading}
            onClick={() => {
              if (expanded) setExpanded(false);
              else if (text) setExpanded(true);
              else void loadRange(0);
            }}
          />
        )}
        {canPreviewImage && (
          <Button
            label={expanded ? 'Hide preview' : 'Preview'}
            size="sm"
            variant="ghost"
            isLoading={loadingAction === 'inspect'}
            isDisabled={loading}
            onClick={() => {
              if (expanded) setExpanded(false);
              else if (imageSource) setExpanded(true);
              else void loadRange(0);
            }}
          />
        )}
        {presentation === 'text' && (
          <Button
            label="Copy"
            size="sm"
            variant="ghost"
            isLoading={loadingAction === 'copy'}
            isDisabled={loading}
            onClick={() => { void copyText(); }}
          />
        )}
        {presentation === 'image' && (
          <Button
            label="Open"
            size="sm"
            variant="ghost"
            isLoading={loadingAction === 'open'}
            isDisabled={loading}
            onClick={() => { void openLocal(); }}
          />
        )}
        <Button
          label="Save a copy"
          size="sm"
          variant="ghost"
          isLoading={loadingAction === 'save'}
          isDisabled={loading}
          onClick={() => { void saveCopy(); }}
        />
      </div>
      {expanded && presentation === 'text' && (
        <div className="mt-2">
          <pre className="max-h-80 overflow-auto rounded-sm border border-border bg-sidebar px-2.5 py-1.5 type-mono text-foreground whitespace-pre">
            {text}
          </pre>
          <div className="flex items-center gap-1">
          {rangeOffset > 0 && (
            <Button
              label="Previous"
              size="sm"
              variant="ghost"
              isLoading={loadingAction === 'inspect'}
              isDisabled={loading}
              onClick={() => { void loadRange(Math.max(0, rangeOffset - OUTPUT_RANGE_BYTES)); }}
            />
          )}
          {nextOffset < totalBytes && (
            <Button
              label="Load more"
              size="sm"
              variant="ghost"
              isLoading={loadingAction === 'inspect'}
              isDisabled={loading}
              onClick={() => { void loadRange(nextOffset); }}
            />
          )}
          <span className="type-hint normal-case tracking-normal text-muted-foreground">
            Bytes {rangeOffset.toLocaleString()}-{Math.max(rangeOffset, nextOffset - 1).toLocaleString()}
          </span>
          </div>
        </div>
      )}
      {expanded && presentation === 'image' && imageSource && (
        <img
          src={imageSource}
          alt={label}
          className="mt-2 max-h-80 max-w-full rounded-sm border border-border object-contain"
        />
      )}
      {actionStatus && <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground" role="status">{actionStatus}</p>}
      {loadError && <p className="mt-1 type-caption text-danger" role="alert">Could not load this saved output.</p>}
    </section>
  );
}

/** Shared empty array, so a stale conversation does not allocate a new one
 *  every render and invalidate the memos below. */
const EMPTY_MARKERS: TaskMarker[] = [];

interface TaskMarker extends PlanWorkTask {
  /** The last transcript entry when this task was first observed, or null when
   *  the task was already active before anything had been said. */
  afterEntryKey: string | null;
}

/**
 * Where one plan task's work begins.
 *
 * It carries the task and nothing else. No state, no count, no action: those
 * are live facts, and a live fact frozen into scrollback becomes a lie the
 * moment you scroll past it. The strip above the transcript owns the present
 * tense.
 */
function TaskDelimiter({ marker }: { marker: TaskMarker }): React.JSX.Element {
  return (
    <div
      role="separator"
      aria-label={`Start of ${marker.execTaskId} ${marker.title}`}
      className="flex items-center gap-2 pt-2"
    >
      <span aria-hidden="true" className="shrink-0 font-mono type-hint normal-case tracking-normal text-muted-foreground">
        {marker.execTaskId}
      </span>
      <span aria-hidden="true" className="min-w-0 shrink truncate type-hint normal-case tracking-normal text-muted-foreground">
        {marker.title}
      </span>
      <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-border" />
    </div>
  );
}

interface HarnessThreadViewProps {
  conversationId: string;
  initialSnapshot?: HarnessConversationSnapshot;
  resumeState?: 'resuming' | 'failed';
  /** Worktree whose current Git status accompanies this conversation's latest completed task. */
  worktreePath?: string | null;
  /** Bottom inset in px to clear the docked composer. */
  bottomInset?: number;
  onStartNewChat?: () => void;
  onReconnect?: () => Promise<void>;
  onStateChange?: (state: string) => void;
  /** The plan task the agent has declared, when this conversation implements a
   *  plan. Used only to mark where a task's work begins. */
  currentTask?: PlanWorkTask | null;
  /** Reveal the existing Git Changes tab in the right workspace panel. */
  onViewChanges?: () => void;
  /** Open the AI review of this worktree's saved changes. */
  onReviewChanges?: () => void;
  onSnapshotLoaded?: (snapshot: HarnessConversationSnapshot) => void;
  /** Open one payload in the centre pane, the way the file tree opens a file. */
  onOpenOutput?: (input: {
    blockId: string;
    title: string;
    body: string | null;
    artifactId: string | null;
    mediaType: string | null;
    byteCount: number | null;
  }) => void;
}

export function HarnessThreadView({
  conversationId,
  initialSnapshot,
  resumeState,
  worktreePath,
  bottomInset = 0,
  currentTask = null,
  onStartNewChat,
  onReconnect,
  onStateChange,
  onSnapshotLoaded,
  onViewChanges,
  onReviewChanges,
  onOpenOutput,
}: HarnessThreadViewProps): React.JSX.Element {
  const seed = initialSnapshot?.binding.id === conversationId ? initialSnapshot : undefined;
  const [items, setItems] = useState<HarnessLedgerItem[]>(() => seed?.items ?? []);
  const [turns, setTurns] = useState<HarnessLedgerTurn[]>(() => seed?.turns ?? []);
  const [state, setState] = useState(() => seed?.binding.state ?? (conversationId ? 'idle' : 'creating'));
  const [initialLoading, setInitialLoading] = useState(() => !seed && Boolean(conversationId));
  const [error, setError] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [answeredRequests, setAnsweredRequests] = useState<Set<string>>(() => new Set());
  const [deltaTails, setDeltaTails] = useState<TurnDeltaTail[]>([]);
  const pendingDeltasRef = useRef<DeltaFragment[]>([]);
  const [incompleteTurns, setIncompleteTurns] = useState<Set<string>>(() => new Set());
  const [persistenceFault, setPersistenceFault] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pendingItems, setPendingItems] = useState<HarnessLedgerItem[]>([]);
  const [isAtLatest, setIsAtLatest] = useState(true);
  const [completionSummary, setCompletionSummary] = useState<WorktreeCompletionSummary | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atLatestRef = useRef(true);
  const lastSequence = useRef(0);
  /** Coalesces live-tail alignment so one render frame owns each scroll. */
  const autoScrollingRef = useRef(false);
  const queuedLiveTailFollowRef = useRef(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const stateRef = useRef(state);
  stateRef.current = state;
  const initialSnapshotRef = useRef(initialSnapshot);
  initialSnapshotRef.current = initialSnapshot;
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;
  const onSnapshotLoadedRef = useRef(onSnapshotLoaded);
  onSnapshotLoadedRef.current = onSnapshotLoaded;
  // This latch survives React StrictMode's development-only effect replay, so
  // one restored completion causes one Git read rather than a duplicate pair.
  const completionSummaryRequestKey = useRef<string | null>(null);
  const latestCompletedTurn = useMemo(() => latestCompletedTurnId(turns), [turns]);

  useEffect(() => {
    let cancelled = false;
    const initial = initialSnapshot?.binding.id === conversationId ? initialSnapshot : undefined;
    setItems(initial?.items ?? []);
    setTurns(initial?.turns ?? []);
    const nextState = initial?.binding.state ?? (conversationId ? 'idle' : 'creating');
    setState(nextState);
    onStateChangeRef.current?.(nextState);
    setInitialLoading(!initial && Boolean(conversationId));
    setError(null);
    setDecisionError(null);
    setAnsweredRequests(new Set());
    setDeltaTails([]);
    setIncompleteTurns(new Set());
    setPersistenceFault(false);
    setReconnecting(false);
    setPendingItems([]);
    setCompletionSummary(null);
    atLatestRef.current = true;
    setIsAtLatest(true);
    lastSequence.current = lastLoadedSequence(initial?.items ?? [], 0);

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
          lastSequence.current = lastLoadedSequence(snapshot.items, 0);
          setState(snapshot.binding.state);
          onStateChangeRef.current?.(snapshot.binding.state);
          setInitialLoading(false);
          onSnapshotLoaded?.(snapshot);
          scrollToBottom('instant');
          return;
        }
        setInitialLoading(false);
        let hasMore = true;
        while (hasMore && !cancelled) {
          const snapshot = await getHarnessConversationSnapshot(conversationId, lastSequence.current);
          if (cancelled) return;
          if (atLatestRef.current) {
            setItems((current) => appendItems(current, snapshot.items));
            setTurns((current) => mergeTurns(current, snapshot.turns));
          } else {
            setPendingItems((current) => appendItems(current, snapshot.items));
            setTurns((current) => mergeTurns(current, snapshot.turns));
          }
          const nextSequence = lastLoadedSequence(snapshot.items, lastSequence.current);
          hasMore = nextSequence > lastSequence.current && nextSequence < snapshot.binding.lastSequence;
          lastSequence.current = nextSequence;
          setState(snapshot.binding.state);
          onStateChangeRef.current?.(snapshot.binding.state);
        }
        if (!cancelled) {
          const tail = await getHarnessConversationPageBefore(conversationId, null);
          if (cancelled) return;
          if (atLatestRef.current) {
            setItems((current) => appendItems(current, tail.items));
            setTurns((current) => mergeTurns(current, tail.turns));
          } else {
            const visibleIds = new Set(itemsRef.current.map((item) => item.id));
            const replacements = tail.items.filter((item) => visibleIds.has(item.id));
            const additions = tail.items.filter((item) => !visibleIds.has(item.id));
            setItems((current) => appendItems(current, replacements));
            setPendingItems((current) => appendItems(current, additions));
            setTurns((current) => mergeTurns(current, tail.turns));
          }
        }
      } catch {
        if (!cancelled) setError('Could not load this coding conversation. Try opening it again.');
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
    const scheduleDeltaCommit = (): void => {
      if (deltaCommitHandle !== null) return;
      deltaCommitHandle = window.setTimeout(commitDeltas, DELTA_COMMIT_MS);
    };
    let unlisten: (() => void) | undefined;
    let unlistenResynchronise: (() => void) | undefined;
    let unlistenPersistenceFailure: (() => void) | undefined;
    void onHarnessEvent((event) => {
      if (event.sessionId !== conversationId) return;
      const delta = eventMessageDelta(event);
      if (delta) {
        // Held in a ref and committed on a frame boundary: an agent producing
        // text faster than the display refreshes must not cost one render per
        // fragment.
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
    void onHarnessPersistenceFailure((failure) => {
      if (failure.conversationId !== conversationId) return;
      const failedTurnId = failure.execTurnId;
      if (failedTurnId) {
        setIncompleteTurns((current) => new Set(current).add(failedTurnId));
      }
      setPersistenceFault(true);
      setState('failed');
      onStateChangeRef.current?.('quarantined');
      scheduleRefresh();
    }).then((stop) => {
      if (cancelled) stop();
      else unlistenPersistenceFailure = stop;
    });
    return () => {
      cancelled = true;
      if (deltaCommitHandle !== null) window.clearTimeout(deltaCommitHandle);
      // Fragments belong to the conversation that produced them; carrying them
      // into the next one would paint another conversation's text.
      pendingDeltasRef.current = [];
      unlisten?.();
      unlistenResynchronise?.();
      unlistenPersistenceFailure?.();
      if (conversationId && itemsRef.current.length > 0) {
        const baseBinding = initialSnapshotRef.current?.binding;
        const binding = baseBinding ? {
          ...baseBinding,
          state: stateRef.current,
          lastSequence: lastSequence.current,
          updatedAt: Date.now(),
        } : {
          id: conversationId,
          threadId: '',
          title: '',
          harnessId: '',
          nativeSessionId: null,
          selectedModelId: null,
          adapterVersion: null,
          state: stateRef.current,
          lastSequence: lastSequence.current,
          createdAt: 0,
          updatedAt: Date.now(),
        };
        onSnapshotLoadedRef.current?.({
          binding,
          items: itemsRef.current,
          turns: turnsRef.current,
        });
      }
    };
  }, [conversationId]);

  useEffect(() => {
    if (!worktreePath || !latestCompletedTurn) {
      completionSummaryRequestKey.current = null;
      setCompletionSummary(null);
      return;
    }
    const target = { conversationId, worktreePath, turnId: latestCompletedTurn };
    const requestKey = [conversationId, worktreePath, latestCompletedTurn].join('\u0000');
    if (completionSummaryRequestKey.current === requestKey) return;
    completionSummaryRequestKey.current = requestKey;

    void getGitStatus(worktreePath)
      .then((changes) => {
        if (completionSummaryRequestKey.current !== requestKey) return;
        const summary = summarizeWorkspaceChanges(changes);
        setCompletionSummary({ ...target, summary });
        if (summary.filesChanged > 0 && atLatestRef.current) scrollToBottom('instant');
      })
      .catch(() => {
        if (completionSummaryRequestKey.current !== requestKey) return;
        // The task completion remains true even if Git cannot be read.
        // Keep the existing neutral completion copy rather than adding an
        // unrelated warning to the task transcript.
        setCompletionSummary({ ...target, summary: null });
      });
  }, [conversationId, latestCompletedTurn, worktreePath]);

  /**
   * Keep a live conversation aligned without treating its own scroll event as
   * user intent. Direct alignment is deliberate: repeated smooth animations
   * target stale heights while text is still arriving, which can leave the
   * renderer in older-history mode and hide the response behind a jump action.
   */
  const scrollToBottom = (behavior: ScrollBehavior = 'instant'): void => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    if (autoScrollingRef.current) {
      queuedLiveTailFollowRef.current = true;
      return;
    }
    autoScrollingRef.current = true;
    window.requestAnimationFrame(() => {
      if (scroller !== scrollRef.current) {
        autoScrollingRef.current = false;
        return;
      }
      scroller.scrollTo({ top: scroller.scrollHeight, behavior });
      window.requestAnimationFrame(() => {
        if (scroller !== scrollRef.current) {
          autoScrollingRef.current = false;
          return;
        }
        autoScrollingRef.current = false;
        if (queuedLiveTailFollowRef.current) {
          queuedLiveTailFollowRef.current = false;
          scrollToBottom(behavior);
          return;
        }
        const latest = nextTranscriptLiveTailState(
          atLatestRef.current,
          false,
          scroller,
        );
        atLatestRef.current = latest;
        setIsAtLatest(latest);
      });
    });
  };

  // Auto-scroll when new items arrive and user is at the bottom.
  useEffect(() => {
    if (atLatestRef.current && items.length > 0) {
      scrollToBottom();
    }
  }, [items.length]);

  const streamedLength = deltaTails.reduce((total, tail) => total + tail.text.length, 0);

  // Auto-scroll when streaming delta tails update (assistant typing).
  useEffect(() => {
    if (atLatestRef.current && streamedLength > 0) {
      scrollToBottom();
    }
  }, [streamedLength]);

  const visibleTails = useMemo(
    () => visibleDeltaTails(deltaTails, items, conversationId),
    [conversationId, deltaTails, items],
  );

  // Saved records replace what they were streaming from, so retired tails are
  // dropped from state rather than filtered on every render forever.
  useEffect(() => {
    if (visibleTails.length !== deltaTails.length) setDeltaTails(visibleTails);
  }, [deltaTails, visibleTails]);

  const decisions = useMemo(
    () => pendingHarnessDecisions(items)
      .filter((decision) => !answeredRequests.has(decision.request.nativeRequestId)),
    [items, answeredRequests],
  );
  const decisionsByItemId = useMemo(
    () => new Map(decisions.map((decision) => [decision.itemId, decision])),
    [decisions],
  );
  const timeline = useMemo(() => buildHarnessTranscript(items, turns), [items, turns]);

  // Where each plan task's work begins.
  //
  // Recorded the first time a task is observed, against whatever was last in
  // the transcript at that moment. It is deliberately not persisted: a marker
  // restored from storage could point at the wrong row after paging in older
  // history, and a visual marker that is confidently wrong is worse than one
  // that only covers what this session watched happen.
  //
  // The conversation id is stored *with* the markers rather than cleared by a
  // second effect. Two effects meant the reset could run after the capture on
  // the very render that switched conversation, throwing away the marker that
  // had just been recorded, and if `currentTask` kept the same identity the
  // capture never ran again and the delimiter was gone for good. One piece of
  // state cannot get that ordering wrong.
  const [markerState, setMarkerState] = useState<{
    conversationId: string;
    markers: TaskMarker[];
  }>(() => ({ conversationId, markers: [] }));
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const currentTaskId = currentTask?.execTaskId ?? null;
  const currentTaskTitle = currentTask?.title ?? null;
  useEffect(() => {
    if (!currentTaskId) return;
    setMarkerState((current) => {
      // Markers belonging to a conversation we have navigated away from are not
      // carried over: a different conversation is a different scrollback.
      const base = current.conversationId === conversationId ? current.markers : [];
      if (base.some((marker) => marker.execTaskId === currentTaskId)) {
        return current.conversationId === conversationId
          ? current
          : { conversationId, markers: base };
      }
      const last = timelineRef.current.at(-1);
      return {
        conversationId,
        markers: [...base, {
          execTaskId: currentTaskId,
          title: currentTaskTitle ?? currentTaskId,
          afterEntryKey: last ? transcriptEntryKey(last) : null,
        }],
      };
    });
  }, [conversationId, currentTaskId, currentTaskTitle]);
  // Reading, not resetting: a stale conversation's markers simply do not apply,
  // and the effect above replaces them on its next run.
  const taskMarkers = markerState.conversationId === conversationId ? markerState.markers : EMPTY_MARKERS;
  const markersAfterEntry = useMemo(() => {
    const byKey = new Map<string, TaskMarker[]>();
    for (const marker of taskMarkers) {
      if (marker.afterEntryKey === null) continue;
      const bucket = byKey.get(marker.afterEntryKey) ?? [];
      bucket.push(marker);
      byKey.set(marker.afterEntryKey, bucket);
    }
    return byKey;
  }, [taskMarkers]);
  const leadingMarkers = useMemo(
    () => taskMarkers.filter((marker) => marker.afterEntryKey === null),
    [taskMarkers],
  );
  // Projection happens here rather than in the row so the row stays a pure view
  // and the tab contract has exactly one producer.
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
  const isWorking = state === 'creating' || state === 'working';
  const hasIncompleteOutput = persistenceFault;

  const handleOpenAttachmentTab = async (
    item: HarnessLedgerItem,
    attachment: ParsedAttachment,
    attachmentIndex: number,
    pastedOrdinal: number | null,
  ): Promise<void> => {
    if (!onOpenOutput) return;

    // Index, not name: two attachments can share a basename, and the tab
    // identity must stay stable and unique per position in the message.
    const blockId = `attachment-${item.id}-${attachmentIndex}`;
    const title = attachment.name;

    // A path attachment is a workspace reference: read that exact file. On
    // failure fall through to the generic fallbacks, but never to an unrelated
    // artifact - that would silently show a different attachment's content.
    if (attachment.path) {
      try {
        const file = await readWorkspaceFile(attachment.path);
        onOpenOutput({
          blockId,
          title,
          body: file.content,
          artifactId: null,
          mediaType: 'text/plain',
          byteCount: utf8ByteLength(file.content),
        });
        return;
      } catch {
        // Path read failed or outside roots; fall through to content blocks.
      }
    } else {
      // A pasted-text attachment is a conversation-owned artifact. Map this
      // attachment to its own artifact by position among the pasted-text
      // attachments, never a blind first pick.
      try {
        const artifacts = await getHarnessItemArtifacts(item.id);
        const target = artifacts[pastedOrdinal ?? 0];
        if (target) {
          onOpenOutput({
            blockId,
            title,
            body: null,
            artifactId: target.artifactId,
            mediaType: target.mediaType ?? 'text/plain',
            byteCount: target.byteCount,
          });
          return;
        }
      } catch {
        // Artifact query failed or not found; fall through.
      }
    }

    // Last resort: surface the item's own inline or artifact content block.
    for (const block of item.contentBlocks ?? []) {
      if (block.storage.kind === 'inline_text') {
        onOpenOutput({
          blockId,
          title,
          body: block.storage.text,
          artifactId: null,
          mediaType: 'text/plain',
          byteCount: utf8ByteLength(block.storage.text),
        });
        return;
      }
      if (block.storage.kind === 'artifact') {
        onOpenOutput({
          blockId,
          title,
          body: null,
          artifactId: block.storage.artifactId,
          mediaType: block.mediaType ?? 'text/plain',
          byteCount: block.byteCount,
        });
        return;
      }
    }

    // Nothing to read: open an empty, clearly-titled tab rather than nothing.
    onOpenOutput({
      blockId,
      title,
      body: '',
      artifactId: null,
      mediaType: 'text/plain',
      byteCount: 0,
    });
  };

  const reconnect = async (): Promise<void> => {
    if (!onReconnect || reconnecting) return;
    setReconnecting(true);
    try {
      await onReconnect();
      setIncompleteTurns(new Set());
      setPersistenceFault(false);
      setError(null);
      setState('ready');
      onStateChangeRef.current?.('ready');
    } catch {
      setError('Could not prepare this coding conversation. Try again.');
    } finally {
      setReconnecting(false);
    }
  };

  const respond = async (nativeRequestId: string, response: Record<string, unknown>): Promise<void> => {
    setDecisionError(null);
    try {
      await respondToHarnessRequest(conversationId, nativeRequestId, response);
      setAnsweredRequests((current) => new Set(current).add(nativeRequestId));
    } catch {
      setDecisionError('Could not send your response. Try again.');
    }
  };

  const oldestSequence = items.at(0)?.sequence ?? null;
  const hasOlder = oldestSequence !== null && oldestSequence > 1;
  const loadOlder = async (): Promise<void> => {
    if (!hasOlder || loadingOlder || oldestSequence === null) return;
    const scroller = scrollRef.current;
    const previousHeight = scroller?.scrollHeight ?? 0;
    setLoadingOlder(true);
    try {
      const page = await getHarnessConversationPageBefore(conversationId, oldestSequence);
      setItems((current) => appendItems(current, page.items));
      setTurns((current) => mergeTurns(current, page.turns));
      window.requestAnimationFrame(() => {
        if (scroller) scroller.scrollTop += scroller.scrollHeight - previousHeight;
      });
    } catch {
      setError('Could not load earlier conversation history. Try again.');
    } finally {
      setLoadingOlder(false);
    }
  };

  const jumpToLatest = (): void => {
    setItems((current) => appendItems(current, pendingItems));
    setPendingItems([]);
    atLatestRef.current = true;
    setIsAtLatest(true);
    scrollToBottom('instant');
  };

  const renderItem = (item: HarnessLedgerItem): React.JSX.Element | null => {
    if (item.kind === 'user_message' || item.kind === 'command') {
      const parsed = parseMessageAttachments(item.textContent);
      return (
        <div key={item.id} className="flex w-full min-w-0 flex-col gap-2 items-end">
          {parsed.hasAttachments && (
            <div className="flex flex-col gap-1.5 items-end max-w-full">
              {parsed.attachments.map((att, idx) => {
                // The k-th pasted-text attachment maps to the k-th stored
                // artifact; path attachments never consult the artifact list.
                const pastedOrdinal = att.isPastedText
                  ? parsed.attachments.slice(0, idx).filter((a) => a.isPastedText).length
                  : null;
                return (
                  <AttachmentCard
                    key={`${item.id}-att-${idx}`}
                    name={att.name}
                    path={att.path}
                    isPastedText={att.isPastedText}
                    onClick={() => {
                      void handleOpenAttachmentTab(item, att, idx, pastedOrdinal);
                    }}
                  />
                );
              })}
            </div>
          )}
          {parsed.cleanPrompt ? (
            <div className="ml-auto min-w-0 w-fit max-w-[min(100%,520px)] break-words [overflow-wrap:anywhere] [word-break:break-word] whitespace-pre-wrap rounded-card border border-border bg-user-message px-3.5 py-2 text-transcript text-foreground select-text">
              {parsed.cleanPrompt}
            </div>
          ) : !parsed.hasAttachments ? (
            <div className="ml-auto min-w-0 w-fit max-w-[min(100%,520px)] break-words [overflow-wrap:anywhere] [word-break:break-word] whitespace-pre-wrap rounded-card border border-border bg-user-message px-3.5 py-2 text-transcript text-foreground select-text">
              {item.textContent}
            </div>
          ) : null}
          <GenericContentBlocks item={item} />
        </div>
      );
    }
    if (item.kind === 'assistant_message') {
      return (
        <div key={item.id} className="mx-auto flex w-full min-w-0 flex-col gap-1.5">
          {item.recovered && (
            <span className="type-hint normal-case tracking-normal text-muted-foreground">Recovered</span>
          )}
          <ThreadAssistantMessage content={item.textContent ?? ''} />
          <GenericContentBlocks item={item} />
        </div>
      );
    }
    if (item.kind === 'error') {
      return (
        <p key={item.id} className="w-full min-w-0 max-w-full break-words [overflow-wrap:anywhere] [word-break:break-word] border-l-2 border-danger pl-3 type-caption text-danger" role="alert">
          {harnessErrorMessage(item)}
        </p>
      );
    }
    const activity = parseHarnessActivity(item);
    if (activity) {
      // A lone tool call renders exactly like one inside a run, so a call does
      // not change shape depending on whether a sibling happened to follow it.
      return (
        <ToolCallRow
          key={item.id}
          label={activity.label}
          chip={toolChipText(activity.detail, item.contentBlocks)}
          status={activity.status}
          blocks={item.contentBlocks}
          {...(openOutputBlock ? { onOpenOutput: openOutputBlock } : {})}
        />
      );
    }
    const decision = decisionsByItemId.get(item.id);
    if (!decision) return null;
    return decision.kind === 'approval' ? (
      <ThreadApprovalRequest
        key={decision.itemId}
        title={decision.request.title}
        description={decision.request.summary}
        choices={decision.request.options.map((option) => ({ id: option.id, label: option.label }))}
        submitLabel="Continue"
        onSubmit={async ([choiceId]) => {
          const choice = decision.request.options.find((option) => option.id === choiceId);
          if (!choice) return;
          await respond(decision.request.nativeRequestId, { decision: choice.id, allow: choice.allows });
        }}
      />
    ) : (
      <ThreadQuestionRequest
        key={decision.itemId}
        prompt={decision.request.prompt}
        choices={decision.request.choices}
        onSubmit={(answer) => respond(decision.request.nativeRequestId, { answer })}
      />
    );
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <h1 className="sr-only">Coding conversation</h1>
      <div
        ref={scrollRef}
        // `overflow-x: clip`, not `hidden`. A hidden-overflow box is still a
        // scroll container, so anything that focused or scrolled an element
        // wider than the column shifted the entire transcript sideways and left
        // the left edge of every message cut off, with no way to scroll back.
        // `clip` makes that impossible rather than unlikely.
        className="thread-scroller min-h-0 min-w-0 flex-1 overflow-x-clip overflow-y-auto"
        style={{ paddingBottom: surfaceBottomInset(bottomInset) }}
        aria-live="polite"
        onScroll={(event) => {
          const target = event.currentTarget;
          const latest = nextTranscriptLiveTailState(
            atLatestRef.current,
            autoScrollingRef.current,
            target,
          );
          atLatestRef.current = latest;
          setIsAtLatest(latest);
        }}
      >
        {/* Centered content container */}
        <div className="mx-auto flex min-h-full w-full min-w-0 max-w-[820px] flex-col px-6 pt-3">
        {resumeState === 'resuming' && (
          <span className="sr-only" role="status">
            Preparing this coding conversation
          </span>
        )}
        {resumeState === 'failed' && (
          <div className="my-3 flex items-center justify-between gap-3 rounded-sm border border-border bg-muted px-3 py-2">
            <p className="type-caption text-muted-foreground">
              This chat is still available to read. Send a message to try again.
            </p>
            {onStartNewChat && (
              <button
                type="button"
                onClick={onStartNewChat}
                className="shrink-0 rounded-sm px-2 py-1 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent"
              >
                Start new chat
              </button>
            )}
          </div>
        )}
        {error ? (
          <div className="my-auto flex flex-1 items-center justify-center py-12">
            <p className="text-center type-caption text-danger" role="alert">{error}</p>
          </div>
        ) : initialLoading ? (
          <ThreadTranscriptSkeleton />
        ) : timeline.length === 0 && visibleTails.length === 0 ? (
          isWorking ? (
            <div className="my-auto flex flex-1 items-center justify-center py-12">
              <LoadingIndicator label="Working" className="type-caption text-muted-foreground" />
            </div>
          ) : (
            <div className="my-auto flex flex-1 items-center justify-center py-12">
              <p className="text-center type-caption text-muted-foreground">
                Send a task to start this coding conversation.
              </p>
            </div>
          )
        ) : (
          <div className="flex w-full min-w-0 flex-col gap-3 py-3">
            {hasOlder && (
              <div className="flex justify-center">
                <Button
                  label="Load earlier activity"
                  size="sm"
                  variant="ghost"
                  isLoading={loadingOlder}
                  isDisabled={loadingOlder}
                  onClick={() => { void loadOlder(); }}
                />
              </div>
            )}
            {pendingItems.length > 0 && (
              <div className="sticky top-2 z-10 flex justify-center">
                <Button
                  label={`Jump to latest (${pendingItems.length})`}
                  size="sm"
                  onClick={jumpToLatest}
                />
              </div>
            )}
            {leadingMarkers.map((marker) => (
              <TaskDelimiter key={`task:${marker.execTaskId}`} marker={marker} />
            ))}
            {timeline.map((entry) => {
              const entryKey = transcriptEntryKey(entry);
              const trailing = markersAfterEntry.get(entryKey);
              // A delimiter sits after the entry that was last when its task was
              // first seen, which reads as "the work below advances this task".
              const withTrailing = (rendered: React.JSX.Element | null): React.JSX.Element | null => {
                if (!trailing) return rendered;
                return (
                  <div key={`entry:${entryKey}`} className="flex w-full min-w-0 flex-col gap-3">
                    {rendered}
                    {trailing.map((marker) => (
                      <TaskDelimiter key={`task:${marker.execTaskId}`} marker={marker} />
                    ))}
                  </div>
                );
              };
              if (entry.kind === 'standalone') {
                return withTrailing(renderItem(entry.item));
              }
              const materializedOutcome = entry.projection
                ? formatTurnOutcome(
                  entry.projection.terminalState,
                  entry.projection.outputDisposition,
                )
                : null;
              const legacyOutcome = !materializedOutcome && entry.status && entry.status !== 'working'
                ? turnOutcome(entry.status, incompleteTurns.has(entry.id))
                : null;
              const lifecycle = entry.projection?.lifecycleState;
              const summaryForTurn = completionSummary?.conversationId === conversationId &&
                completionSummary.turnId === entry.id &&
                completionSummary.worktreePath === worktreePath
                ? completionSummary.summary
                : null;
              // Do not hide integrity-sensitive terminal states such as a
              // partial or missing saved response behind a Git summary.
              const showsChangeSummary = entry.id === latestCompletedTurn &&
                materializedOutcome?.primary === 'Task completed' &&
                summaryForTurn !== null && summaryForTurn.filesChanged > 0;
              return withTrailing(
                <section key={entry.id} className="flex w-full min-w-0 flex-col gap-2" aria-label="Coding task">
                  {entry.userItem && renderItem(entry.userItem)}
                  {entry.rows.map((row) => row.kind === 'item' ? renderItem(row.item) : (
                    <div key={`activity:${row.items[0]?.id ?? entry.id}`} className="flex w-full min-w-0 flex-col gap-1">
                      {row.activities.map((activity, index) => {
                        // Activities and their items are built in step, so the
                        // payload for one call is the item at the same index.
                        const source = row.items[index] ?? row.items[0];
                        const blocks = source?.contentBlocks ?? [];
                        return (
                          <ToolCallRow
                            key={activity.id}
                            label={activity.label}
                            chip={toolChipText(activity.detail, blocks)}
                            status={activity.status}
                            blocks={blocks}
                            {...(openOutputBlock ? { onOpenOutput: openOutputBlock } : {})}
                          />
                        );
                      })}
                    </div>
                  ))}
                  {lifecycle === 'finalizing' && (
                    <LoadingIndicator
                      label="Saving the latest response"
                      className="type-hint normal-case tracking-normal text-muted-foreground"
                    />
                  )}
                  {lifecycle === 'catching_up' && (
                    <LoadingIndicator
                      label="Catching up on recent activity"
                      className="type-hint normal-case tracking-normal text-muted-foreground"
                    />
                  )}
                  {materializedOutcome && lifecycle !== 'finalizing' && lifecycle !== 'catching_up' && (
                    showsChangeSummary ? (
                      <TaskCompletionSummary summary={summaryForTurn} onViewChanges={onViewChanges} onReviewChanges={onReviewChanges} />
                    ) : (
                      <div className={`type-hint normal-case tracking-normal ${materializedOutcome.tone === 'danger' ? 'text-danger' : 'text-muted-foreground'}`}>
                        <p>{materializedOutcome.primary}</p>
                        {materializedOutcome.secondary && <p>{materializedOutcome.secondary}</p>}
                      </div>
                    )
                  )}
                  {legacyOutcome && (
                    <p className={`type-hint normal-case tracking-normal ${entry.status === 'completed' ? 'text-muted-foreground' : 'text-danger'}`}>
                      {legacyOutcome}
                    </p>
                  )}
                </section>,
              );
            })}
            {isAtLatest && visibleTails.map((tail) => (
              <div key={tail.itemId} className="mx-auto flex w-full min-w-0 flex-col gap-1.5">
                <ThreadAssistantMessage
                  content={tail.text}
                  streaming
                />
              </div>
            ))}
            {hasIncompleteOutput && (
              <Banner
                status="error"
                container="card"
                title="The latest response was not saved completely."
                description="Your saved history is available. Send a new message to continue."
                endContent={(
                  <div className="flex shrink-0 items-center gap-1">
                  {onReconnect && (
                    <Button
                      label="Try again"
                      isLoading={reconnecting}
                      isDisabled={reconnecting}
                      onClick={() => { void reconnect(); }}
                      size="sm"
                    />
                  )}
                  {onStartNewChat && (
                    <Button
                      label="Start new chat"
                      onClick={onStartNewChat}
                      size="sm"
                      variant="ghost"
                    />
                  )}
                  </div>
                )}
              />
            )}
            {decisionError && <p className="type-caption text-danger" role="alert">{decisionError}</p>}
            {isWorking && <ThreadLoadingIndicator label="Working" />}
          </div>
        )}
        </div>{/* End centered content container */}
      </div>
    </div>
  );
}
