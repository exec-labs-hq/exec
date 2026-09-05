/**
 * Saved coding conversations for the active worktree.
 *
 * Feature: `planning/features/2026-08-13-conversation-history-and-agent-handoff.md`.
 *
 * One row is one durable Exec conversation, never one native agent session, so
 * changing agent or model updates a row in place instead of adding another. The
 * pane reads bounded metadata pages: it never loads a timeline, a tool body, or
 * an attachment until a person opens a conversation.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { LoadingIndicator } from '../shared/LoadingIndicator.js';
import { NewGlyph } from '../shared/icons.js';
import {
  CONVERSATION_PAGE_SIZE,
  listHarnessConversationPage,
  type ConversationListActivity,
  type ConversationListItem,
} from '../shared/ipc.js';
import { errorMessage } from '../shared/operations.js';
import { mergeAppend, mergeRefresh, updatedLabel } from './conversation-list.js';

/** Row geometry is fixed so windowing math needs no measurement pass. */
const ROW_HEIGHT = 58;
/** Below this many loaded rows, mounting every row is cheaper than windowing. */
const WINDOW_THRESHOLD = 60;
/** Rows rendered beyond each edge of the viewport, so scrolling stays quiet. */
const OVERSCAN_ROWS = 8;
/** Distance from the end of the list that starts the next page request. */
const PAGE_TRIGGER_PX = ROW_HEIGHT * 6;

interface LoadState {
  /** True only for the first page of a worktree, when nothing is painted yet. */
  initialLoading: boolean;
  loadingMore: boolean;
  /** The whole list failed with nothing to show. */
  error: string | null;
  /** A later page failed. Loaded rows stay interactive. */
  pageError: boolean;
}

const IDLE: LoadState = { initialLoading: false, loadingMore: false, error: null, pageError: false };

export interface ConversationsPaneProps {
  /** The active worktree's thread, or null when no worktree is open. */
  threadId: string | null;
  /** The conversation shown in the center workspace, if any. */
  activeConversationId: string | null;
  /** Changes whenever durable conversation metadata may have moved. */
  refreshToken: number;
  onOpenConversation: (item: ConversationListItem) => void;
  onNewConversation: () => void;
}

export function ConversationsPane({
  threadId,
  activeConversationId,
  refreshToken,
  onOpenConversation,
  onNewConversation,
}: ConversationsPaneProps): React.JSX.Element {
  const [items, setItems] = useState<ConversationListItem[]>([]);
  const [state, setState] = useState<LoadState>(IDLE);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const loadedCountRef = useRef(0);
  loadedCountRef.current = items.length;
  /** The cursor for the next page, or null at the end of history. */
  const cursorRef = useRef<string | null>(null);
  const reachedEndRef = useRef(false);
  const inFlightRef = useRef(false);
  /** An invalidation that arrived mid-request is deferred, never dropped. */
  const pendingRefreshRef = useRef(false);
  /** Results from a superseded worktree or refresh are ignored, not merged. */
  const generationRef = useRef(0);

  const loadPage = useCallback(
    async (mode: 'first' | 'next' | 'refresh'): Promise<void> => {
      if (!threadId) return;
      if (inFlightRef.current) {
        // Losing an invalidation would leave a stale row visible until the next
        // unrelated change, so remember it and run it once this request lands.
        if (mode === 'refresh') pendingRefreshRef.current = true;
        return;
      }
      if (mode === 'next' && (reachedEndRef.current || cursorRef.current === null)) return;
      const generation = generationRef.current;
      inFlightRef.current = true;
      setState((current) => ({
        ...current,
        initialLoading: mode === 'first',
        loadingMore: mode === 'next',
        error: mode === 'first' ? null : current.error,
        pageError: mode === 'next' ? false : current.pageError,
      }));
      try {
        const cursor = mode === 'next' ? cursorRef.current : null;
        const page = await listHarnessConversationPage(threadId, cursor, CONVERSATION_PAGE_SIZE);
        if (generation !== generationRef.current) return;
        if (mode === 'next') {
          setItems((current) => mergeAppend(current, page.items));
          cursorRef.current = page.nextCursor;
          reachedEndRef.current = page.nextCursor === null;
        } else if (mode === 'first') {
          setItems(page.items);
          cursorRef.current = page.nextCursor;
          reachedEndRef.current = page.nextCursor === null;
        } else {
          // A refresh replaces the range page one covers and keeps only the
          // deeper rows it could not observe, so a deleted or archived
          // conversation cannot linger and ordering stays intact.
          setItems((current) => mergeRefresh(current, page));
          if (page.nextCursor === null) {
            cursorRef.current = null;
            reachedEndRef.current = true;
          }
        }
        setState(IDLE);
      } catch (error) {
        if (generation !== generationRef.current) return;
        setState((current) => {
          // A failed background refresh must not replace history a person can
          // still read; only an empty list reports the failure.
          if (mode === 'next') return { ...current, initialLoading: false, loadingMore: false, pageError: true };
          if (mode === 'refresh' && loadedCountRef.current > 0) {
            return { ...current, initialLoading: false, loadingMore: false };
          }
          return { initialLoading: false, loadingMore: false, error: errorMessage(error), pageError: false };
        });
      } finally {
        if (generation === generationRef.current) {
          inFlightRef.current = false;
          if (pendingRefreshRef.current) {
            pendingRefreshRef.current = false;
            void loadPage('refresh');
          }
        }
      }
    },
    [threadId],
  );

  // A worktree owns its own list. Switching worktrees discards rows, cursor,
  // and any in-flight page rather than blending two histories.
  useEffect(() => {
    generationRef.current += 1;
    inFlightRef.current = false;
    pendingRefreshRef.current = false;
    cursorRef.current = null;
    reachedEndRef.current = false;
    setItems([]);
    setState(threadId ? { ...IDLE, initialLoading: true } : IDLE);
    setScrollTop(0);
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
    if (threadId) void loadPage('first');
  }, [threadId, loadPage]);

  // Durable metadata can move a row above a cursor a previous page already
  // passed. Refreshing page one and merging by id finds it without dropping
  // rows the person has already scrolled to.
  useEffect(() => {
    if (!threadId || refreshToken === 0) return;
    void loadPage('refresh');
  }, [refreshToken, threadId, loadPage]);

  const onScroll = useCallback((): void => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    setScrollTop(scroller.scrollTop);
    setViewportHeight(scroller.clientHeight);
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= PAGE_TRIGGER_PX) {
      void loadPage('next');
    }
  }, [loadPage]);

  // A short list may never scroll, so the first viewport also has to be able to
  // pull the next page.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    setViewportHeight(scroller.clientHeight);
    if (items.length > 0 && scroller.scrollHeight <= scroller.clientHeight) void loadPage('next');
  }, [items.length, loadPage]);

  const windowed = items.length > WINDOW_THRESHOLD;
  const { start, end } = useMemo(() => {
    if (!windowed) return { start: 0, end: items.length };
    const visible = Math.ceil((viewportHeight || ROW_HEIGHT * 12) / ROW_HEIGHT);
    return {
      start: Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS),
      end: Math.min(items.length, Math.floor(scrollTop / ROW_HEIGHT) + visible + OVERSCAN_ROWS),
    };
  }, [windowed, items.length, scrollTop, viewportHeight]);

  // Windowing must never unmount the row that holds focus or the selected row:
  // removing either would move focus to the document and lose a person's place.
  const rendered = useMemo(() => {
    const window = items.slice(start, end).map((item, index) => ({ item, index: start + index }));
    if (!windowed) return window;
    const pinned = items
      .map((item, index) => ({ item, index }))
      .filter(({ item, index }) =>
        (index < start || index >= end) &&
        (item.conversationId === focusedId || item.conversationId === activeConversationId));
    return [...pinned, ...window].sort((left, right) => left.index - right.index);
  }, [items, start, end, windowed, focusedId, activeConversationId]);

  const isEmpty = !state.initialLoading && !state.error && items.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-3 px-4">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
          Conversations
        </h2>
        <button
          type="button"
          onClick={onNewConversation}
          disabled={!threadId}
          aria-label="New conversation"
          title="New conversation"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground disabled:pointer-events-none disabled:opacity-40"
        >
          <Icon icon={NewGlyph} size="xsm" color="inherit" />
        </button>
      </header>

      <div
        ref={scrollerRef}
        onScroll={onScroll}
        className="thread-scroller min-h-0 flex-1 overflow-y-auto px-2 pb-3"
      >
        {state.initialLoading && items.length === 0 ? (
          <LoadingIndicator label="Loading conversations" className="px-2 py-2 text-[13px] text-muted-foreground" />
        ) : state.error && items.length === 0 ? (
          <div className="px-2 py-2" role="alert">
            <p className="text-[13px] text-danger">{state.error}</p>
            <button
              type="button"
              onClick={() => void loadPage('first')}
              className="mt-1.5 rounded-sm px-1.5 py-1 text-[12.5px] text-foreground underline-offset-2 outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
            >
              Try again
            </button>
          </div>
        ) : isEmpty ? (
          <div className="grid min-h-40 place-items-center px-5 text-center">
            <div>
              <p className="text-[13px] text-foreground">No conversations yet</p>
              <p className="mt-1 text-[12px] text-muted-foreground">Start a task in this worktree to create one.</p>
            </div>
          </div>
        ) : (
          <div
            role="list"
            style={windowed ? { height: items.length * ROW_HEIGHT, position: 'relative' } : undefined}
          >
            {rendered.map(({ item, index }) => (
              <ConversationRow
                key={item.conversationId}
                item={item}
                selected={item.conversationId === activeConversationId}
                offset={windowed ? index * ROW_HEIGHT : null}
                onOpen={() => onOpenConversation(item)}
                onFocus={() => setFocusedId(item.conversationId)}
              />
            ))}
          </div>
        )}

        {state.loadingMore && (
          <LoadingIndicator label="Loading more conversations" className="px-2 py-1.5 text-[12px] text-muted-foreground" />
        )}
        {state.pageError && (
          <div className="flex items-center gap-2 px-2 py-1.5" role="status">
            <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">Couldn&apos;t load more conversations.</span>
            <button
              type="button"
              onClick={() => void loadPage('next')}
              className="shrink-0 rounded-sm px-1.5 py-0.5 text-[12px] text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
            >
              Try again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function ConversationRow({
  item,
  selected,
  offset,
  onOpen,
  onFocus,
}: {
  item: ConversationListItem;
  selected: boolean;
  offset: number | null;
  onOpen: () => void;
  onFocus: () => void;
}): React.JSX.Element {
  const status = activityLabel(item.activity) ?? updatedLabel(item.updatedAt);
  const provenance = agentLine(item);
  return (
    <div
      role="listitem"
      style={offset === null ? undefined : { position: 'absolute', top: offset, left: 0, right: 0, height: ROW_HEIGHT }}
    >
      <button
        type="button"
        onClick={onOpen}
        onFocus={onFocus}
        aria-current={selected ? 'true' : undefined}
        aria-label={`${item.title}. ${provenance}. ${status}`}
        title={item.title}
        className={
          'relative flex w-full flex-col justify-center gap-1 rounded-sm px-3 text-left outline-none transition-colors duration-(--duration-fast) ' +
          (selected ? 'bg-accent' : 'hover:bg-muted focus-visible:bg-muted')
        }
        style={{ height: ROW_HEIGHT - 4, marginBlock: 2 }}
      >
        {/* A selected row is marked by shape as well as surface colour, and the
            marker sits outside the text flow so titles keep one left edge. */}
        {selected && (
          <span aria-hidden="true" className="absolute left-0.5 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-primary" />
        )}
        <span className={'w-full truncate type-caption font-medium ' + (selected ? 'text-foreground' : 'text-foreground/90')}>
          {item.title}
        </span>
        <span className="flex w-full min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground">{provenance}</span>
          <span className={'shrink-0 text-[11.5px] ' + statusTone(item.activity)}>{status}</span>
        </span>
      </button>
    </div>
  );
}

/** `Codex · GPT-5.6`, using last-known labels so an offline agent still reads. */
function agentLine(item: ConversationListItem): string {
  // Internal identifiers are never shown. An agent Exec has a record of but no
  // label for is named honestly rather than by its id.
  const agent = item.agentDisplayName ?? (item.agentId ? 'Unknown agent' : 'No agent');
  return item.modelDisplayName ? `${agent} · ${item.modelDisplayName}` : agent;
}

function activityLabel(activity: ConversationListActivity): string | null {
  if (activity === 'working') return 'Working';
  if (activity === 'preparing') return 'Preparing';
  if (activity === 'needs_attention') return 'Needs attention';
  return null;
}

function statusTone(activity: ConversationListActivity): string {
  if (activity === 'needs_attention') return 'text-danger';
  if (activity === 'working') return 'text-act';
  return 'text-muted-foreground';
}
