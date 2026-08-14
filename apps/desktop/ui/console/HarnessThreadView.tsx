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
  onHarnessEvent,
  onHarnessPersistenceFailure,
  onHarnessResynchronise,
  openHarnessArtifactLocal,
  respondToHarnessRequest,
  readHarnessArtifactRange,
  saveHarnessArtifactCopy,
  type HarnessConversationSnapshot,
  type HarnessContentBlock,
  type HarnessLedgerItem,
  type HarnessLedgerTurn,
} from '../shared/ipc.js';
import { pendingHarnessDecisions } from './harness-decisions.js';
import {
  buildHarnessTranscript,
  artifactFileName,
  artifactPresentation,
  appendTurnDeltaTail,
  advanceTurnDeltaTail,
  createTurnDeltaTail,
  genericContentFallback,
  harnessErrorMessage,
  newestAssistantSequence,
  parseHarnessActivity,
  formatTurnOutcome,
  turnOutcome,
  type TurnDeltaTail,
} from './harness-transcript.js';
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

function eventMessageDelta(event: HarnessEventEnvelope): { execTurnId: string; text: string } | null {
  if (event.event.kind !== 'message_delta' || !event.execTurnId) return null;
  const delta = event.event as MessageDeltaEvent;
  return { execTurnId: event.execTurnId, text: delta.text };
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
    <div className="flex max-w-[680px] flex-col gap-1">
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
            label={loading ? 'Loading saved content' : 'Load more saved content'}
            size="sm"
            variant="ghost"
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
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [imageSource, setImageSource] = useState<string | null>(null);

  const loadRange = async (offset = rangeOffset): Promise<void> => {
    if (loading || (totalBytes > 0 && offset >= totalBytes)) return;
    setLoading(true);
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
      setLoading(false);
    }
  };

  const copyText = async (): Promise<void> => {
    if (totalBytes > COPY_CONFIRM_BYTES && !window.confirm('Copy more than 10 MiB of saved output to the clipboard?')) return;
    setLoading(true);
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
      setLoading(false);
    }
  };

  const saveCopy = async (): Promise<void> => {
    setLoading(true);
    setLoadError(false);
    setActionStatus(null);
    try {
      const saved = await saveHarnessArtifactCopy(artifactId, artifactFileName(label, mediaType));
      if (saved) setActionStatus('Copy saved');
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  };

  const openLocal = async (): Promise<void> => {
    setLoading(true);
    setLoadError(false);
    try {
      await openHarnessArtifactLocal(artifactId);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  };

  const canPreviewImage = presentation === 'image'
    && complete
    && totalBytes > 0
    && totalBytes <= MAX_IMAGE_PREVIEW_BYTES;
  const nextOffset = rangeOffset + loadedBytes;

  return (
    <section className="max-w-[680px] border-l border-border py-1 pl-3" aria-label={label}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="type-caption font-medium text-foreground">{label}</p>
        <span className="type-hint normal-case tracking-normal text-muted-foreground">
          {[mediaType, byteCount === null ? null : `${byteCount.toLocaleString()} bytes`, complete ? 'Saved locally' : 'Partial']
            .filter(Boolean)
            .join(' - ')}
        </span>
        {presentation === 'text' && (
          <Button
            label={expanded ? 'Collapse' : loading ? 'Loading...' : 'Inspect'}
            size="sm"
            variant="ghost"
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
            label={expanded ? 'Hide preview' : loading ? 'Loading...' : 'Preview'}
            size="sm"
            variant="ghost"
            isDisabled={loading}
            onClick={() => {
              if (expanded) setExpanded(false);
              else if (imageSource) setExpanded(true);
              else void loadRange(0);
            }}
          />
        )}
        {presentation === 'text' && (
          <Button label="Copy" size="sm" variant="ghost" isDisabled={loading} onClick={() => { void copyText(); }} />
        )}
        {presentation === 'image' && (
          <Button label="Open" size="sm" variant="ghost" isDisabled={loading} onClick={() => { void openLocal(); }} />
        )}
        <Button label="Save a copy" size="sm" variant="ghost" isDisabled={loading} onClick={() => { void saveCopy(); }} />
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
              isDisabled={loading}
              onClick={() => { void loadRange(Math.max(0, rangeOffset - OUTPUT_RANGE_BYTES)); }}
            />
          )}
          {nextOffset < totalBytes && (
            <Button
              label={loading ? 'Loading...' : 'Load more'}
              size="sm"
              variant="ghost"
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

interface HarnessThreadViewProps {
  conversationId: string;
  initialSnapshot?: HarnessConversationSnapshot;
  resumeState?: 'resuming' | 'failed';
  /** Bottom inset in px to clear the docked composer. */
  bottomInset?: number;
  onStartNewChat?: () => void;
  onReconnect?: () => Promise<void>;
  onStateChange?: (state: string) => void;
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
  bottomInset = 0,
  onStartNewChat,
  onReconnect,
  onStateChange,
  onOpenOutput,
}: HarnessThreadViewProps): React.JSX.Element {
  const seed = initialSnapshot?.binding.id === conversationId ? initialSnapshot : undefined;
  const [items, setItems] = useState<HarnessLedgerItem[]>(() => seed?.items ?? []);
  const [turns, setTurns] = useState<HarnessLedgerTurn[]>(() => seed?.turns ?? []);
  const [state, setState] = useState(() => seed?.binding.state ?? 'creating');
  const [error, setError] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [answeredRequests, setAnsweredRequests] = useState<Set<string>>(() => new Set());
  const [deltaTail, setDeltaTail] = useState<TurnDeltaTail | null>(null);
  const [incompleteTurns, setIncompleteTurns] = useState<Set<string>>(() => new Set());
  const [persistenceFault, setPersistenceFault] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pendingItems, setPendingItems] = useState<HarnessLedgerItem[]>([]);
  const [isAtLatest, setIsAtLatest] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atLatestRef = useRef(true);
  const lastSequence = useRef(0);
  /** Tracks whether an auto-scroll is in progress to avoid stacking rAFs. */
  const autoScrollingRef = useRef(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;

  useEffect(() => {
    let cancelled = false;
    const initial = initialSnapshot?.binding.id === conversationId ? initialSnapshot : undefined;
    setItems(initial?.items ?? []);
    setTurns(initial?.turns ?? []);
    setState(initial?.binding.state ?? 'creating');
    onStateChangeRef.current?.(initial?.binding.state ?? 'creating');
    setError(null);
    setDecisionError(null);
    setAnsweredRequests(new Set());
    setDeltaTail(null);
    setIncompleteTurns(new Set());
    setPersistenceFault(false);
    setReconnecting(false);
    setPendingItems([]);
    atLatestRef.current = true;
    setIsAtLatest(true);
    lastSequence.current = lastLoadedSequence(initial?.items ?? [], 0);

    let refreshing = false;
    let refreshQueued = false;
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
          scrollToBottom('instant');
          return;
        }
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
    let unlisten: (() => void) | undefined;
    let unlistenResynchronise: (() => void) | undefined;
    let unlistenPersistenceFailure: (() => void) | undefined;
    void onHarnessEvent((event) => {
      if (event.sessionId !== conversationId) return;
      const delta = eventMessageDelta(event);
      if (delta) {
        setDeltaTail((current) => {
          if (current?.execTurnId === delta.execTurnId && current.conversationId === conversationId) {
            return appendTurnDeltaTail(current, delta.text);
          }
          return createTurnDeltaTail({
            conversationId,
            execTurnId: delta.execTurnId,
            baselineAssistantSequence: newestAssistantSequence(itemsRef.current, delta.execTurnId),
            text: delta.text,
          });
        });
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
      unlisten?.();
      unlistenResynchronise?.();
      unlistenPersistenceFailure?.();
    };
  }, [conversationId, initialSnapshot]);

  /** Scroll to the bottom of the thread. Uses smooth scrolling by default for
   * a polished feel when following streaming content. */
  const scrollToBottom = (behavior: ScrollBehavior = 'smooth'): void => {
    const scroller = scrollRef.current;
    if (!scroller || autoScrollingRef.current) return;
    autoScrollingRef.current = true;
    window.requestAnimationFrame(() => {
      if (scroller) {
        scroller.scrollTo({ top: scroller.scrollHeight, behavior });
      }
      // Allow another scroll after a short debounce to avoid jitter.
      setTimeout(() => { autoScrollingRef.current = false; }, 50);
    });
  };

  // Auto-scroll when new items arrive and user is at the bottom.
  useEffect(() => {
    if (atLatestRef.current && items.length > 0) {
      scrollToBottom();
    }
  }, [items.length]);

  // Auto-scroll when streaming delta tail updates (assistant typing).
  useEffect(() => {
    if (atLatestRef.current && deltaTail) {
      scrollToBottom();
    }
  }, [deltaTail?.text.length]);

  const visibleDeltaTail = useMemo(() => {
    if (!deltaTail) return null;
    return advanceTurnDeltaTail(deltaTail, {
      kind: 'ledger_loaded',
      conversationId,
      execTurnId: deltaTail.execTurnId,
      newestAssistantSequence: newestAssistantSequence(items, deltaTail.execTurnId),
    });
  }, [conversationId, deltaTail, items]);

  useEffect(() => {
    if (deltaTail && visibleDeltaTail === null) setDeltaTail(null);
  }, [deltaTail, visibleDeltaTail]);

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
      setError('Could not reconnect this coding conversation. Try again.');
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
      return (
        <div key={item.id} className="flex flex-col gap-1.5">
          <div className="ml-auto max-w-[680px] rounded-card border border-border bg-card px-2.5 py-1.5 text-transcript text-foreground">
            {item.textContent}
          </div>
          <GenericContentBlocks item={item} />
        </div>
      );
    }
    if (item.kind === 'assistant_message') {
      return (
        <div key={item.id} className="flex flex-col gap-1.5">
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
        <p key={item.id} className="max-w-[680px] border-l-2 border-danger pl-3 type-caption text-danger" role="alert">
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
        className="thread-scroller min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
        style={{ paddingBottom: Math.max(24, bottomInset + 16) }}
        aria-live="polite"
        onScroll={(event) => {
          const target = event.currentTarget;
          const latest = target.scrollHeight - target.scrollTop - target.clientHeight < 80;
          atLatestRef.current = latest;
          setIsAtLatest(latest);
        }}
      >
        {/* Centered content container */}
        <div className="mx-auto w-full max-w-[900px] px-8 pt-3">
        {resumeState === 'resuming' && (
          <p className="py-2 type-caption text-muted-foreground" role="status">
            Reconnecting to this coding conversation.
          </p>
        )}
        {resumeState === 'failed' && (
          <div className="my-3 flex items-center justify-between gap-3 rounded-sm border border-border bg-muted px-3 py-2">
            <p className="type-caption text-muted-foreground">
              This chat is still available to read, but it could not reconnect.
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
          <p className="py-12 text-center type-caption text-danger" role="alert">{error}</p>
        ) : timeline.length === 0 && visibleDeltaTail === null ? (
          <p className="py-20 text-center type-caption text-muted-foreground">
            {isWorking ? 'Preparing your coding conversation.' : 'Send a task to start this coding conversation.'}
          </p>
        ) : (
          <div className="flex min-w-0 flex-col gap-3 py-3">
            {hasOlder && (
              <div className="flex justify-center">
                <Button
                  label={loadingOlder ? 'Loading...' : 'Load earlier activity'}
                  size="sm"
                  variant="ghost"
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
            {timeline.map((entry) => {
              if (entry.kind === 'standalone') {
                return renderItem(entry.item);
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
              return (
                <section key={entry.id} className="flex min-w-0 flex-col gap-2" aria-label="Coding task">
                  {entry.userItem && renderItem(entry.userItem)}
                  {entry.rows.map((row) => row.kind === 'item' ? renderItem(row.item) : (
                    <div key={`activity:${row.items[0]?.id ?? entry.id}`} className="flex min-w-0 flex-col gap-1">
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
                    <p className="type-hint normal-case tracking-normal text-muted-foreground" role="status">
                      Saving the latest response...
                    </p>
                  )}
                  {lifecycle === 'catching_up' && (
                    <p className="type-hint normal-case tracking-normal text-muted-foreground" role="status">
                      Catching up on recent activity...
                    </p>
                  )}
                  {materializedOutcome && lifecycle !== 'finalizing' && lifecycle !== 'catching_up' && (
                    <div className={`type-hint normal-case tracking-normal ${materializedOutcome.tone === 'danger' ? 'text-danger' : 'text-muted-foreground'}`}>
                      <p>{materializedOutcome.primary}</p>
                      {materializedOutcome.secondary && <p>{materializedOutcome.secondary}</p>}
                    </div>
                  )}
                  {legacyOutcome && (
                    <p className={`type-hint normal-case tracking-normal ${entry.status === 'completed' ? 'text-muted-foreground' : 'text-danger'}`}>
                      {legacyOutcome}
                    </p>
                  )}
                </section>
              );
            })}
            {visibleDeltaTail && isAtLatest && (
              <ThreadAssistantMessage
                key={visibleDeltaTail.execTurnId}
                content={visibleDeltaTail.text}
                streaming
              />
            )}
            {hasIncompleteOutput && (
              <Banner
                status="error"
                container="card"
                title="This conversation needs to reconnect."
                description="Reconnecting keeps this saved history and does not repeat the last task."
                endContent={(
                  <div className="flex shrink-0 items-center gap-1">
                  {onReconnect && (
                    <Button
                      label={reconnecting ? 'Reopening...' : 'Reconnect'}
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
