import { useEffect, useRef, useState } from 'react';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';
import { PillLoader } from '../../../components/PillLoader.js';
import { PillLoaderStatus } from '../../../components/PillLoaderStatus.js';
import {
  buildSessionTimeTabs,
  filterSessionsByTime,
  groupSessions,
  type SessionTimeFilter,
} from './model/session-groups.js';
import { popoverItems, type PopoverSessionItem } from './model/worktree-activity.js';
import { SidebarSessionSummary } from './SidebarSessionSummary.js';
import { useThreadSessions } from './useThreadSessions.js';

/** Plenty for one workspace; the daemon enforces its own cap on top. */
const ROWS_REQUESTED = 500;
/** Number of sessions revealed per scroll page so multi-week histories stay effortless. */
const PAGE_SIZE = 12;
const LOAD_MORE_DELAY_MS = 160;

export interface SidebarSessionsDialogProps {
  onClose: () => void;
  threadId: string;
  worktreeName: string;
  /** The count the sidebar already knows, so an empty first read is not mistaken for no sessions. */
  expectedTotal: number;
  onSelectSession: (session: PopoverSessionItem) => void;
}

/**
 * Every chat and worker of one workspace, grouped by what needs a person.
 * Mount it only while it is shown: it reads, and keeps current, only while mounted.
 */
export function SidebarSessionsDialog({
  onClose,
  threadId,
  worktreeName,
  expectedTotal,
  onSelectSession,
}: SidebarSessionsDialogProps): React.JSX.Element {
  const live = useThreadSessions(threadId, ROWS_REQUESTED);
  const [activeFilter, setActiveFilter] = useState<SessionTimeFilter>('all');
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    setActiveFilter('all');
    setVisibleCount(PAGE_SIZE);
    setLoadingMore(false);
  }, [threadId]);

  useEffect(() => () => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
  }, []);

  const allItems = popoverItems(live.sessions);
  const timeTabs = buildSessionTimeTabs(allItems);
  const effectiveFilter = timeTabs.some((tab) => tab.id === activeFilter) ? activeFilter : 'all';
  const filteredItems = filterSessionsByTime(allItems, effectiveFilter);
  const visibleItems = filteredItems.slice(0, visibleCount);
  const groups = groupSessions(visibleItems);
  const hasMore = visibleItems.length < filteredItems.length;

  const shown = live.sessions.length;
  const total = Math.max(live.counts.total, expectedTotal);
  const failed = Boolean(live.error) && shown === 0;
  const loading = !failed && shown === 0 && expectedTotal > 0;

  const loadNextPage = (): void => {
    if (!hasMore || loadingMore) return;
    setLoadingMore(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      setVisibleCount((prev) => prev + PAGE_SIZE);
      setLoadingMore(false);
    }, LOAD_MORE_DELAY_MS);
  };

  const handleScroll = (event: React.UIEvent<HTMLDivElement>): void => {
    if (!hasMore || loadingMore) return;
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 48) {
      loadNextPage();
    }
  };

  const handleSelectTimeFilter = (next: SessionTimeFilter): void => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    setActiveFilter(next);
    setVisibleCount(PAGE_SIZE);
    setLoadingMore(false);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Sessions"
      subtitle={`${worktreeName} - ${total} ${total === 1 ? 'session' : 'sessions'}`}
      width={480}
      density="compact"
    >
      {timeTabs.length > 0 && (
        <div
          role="tablist"
          aria-label="Filter sessions by time"
          className="mb-2 flex items-center gap-1 rounded-sm bg-muted/40 p-1"
        >
          {timeTabs.map((tab) => {
            const active = effectiveFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSelectTimeFilter(tab.id)}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-sm px-2.5 py-1 type-caption font-medium transition-colors outline-none ${
                  active
                    ? 'bg-background text-foreground shadow-panel'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <span>{tab.label}</span>
                <span className="type-hint font-normal text-muted-foreground">{tab.count}</span>
              </button>
            );
          })}
        </div>
      )}
      <div onScroll={handleScroll} className="-mx-1 max-h-[60vh] overflow-y-auto">
        {failed && (
          <>
            <ErrorNotice
              title="Couldn't load sessions"
              action={live.retry ? { label: 'Try again', onClick: live.retry } : undefined}
            />
            <p className="px-2 py-6 text-center type-caption text-muted-foreground">Sessions unavailable.</p>
          </>
        )}
        {loading && (
          <div className="flex h-56 items-center justify-center">
            <PillLoaderStatus label="Loading sessions" />
          </div>
        )}
        {groups.map((group) => (
          <section key={group.id} aria-label={group.label}>
            <h3 className="flex items-center gap-1.5 px-2 pb-1 pt-3 type-hint font-medium normal-case tracking-normal text-muted-foreground">
              {group.label}
              <span className="font-normal">{group.items.length}</span>
            </h3>
            <ul>
              {group.items.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    disabled={!session.conversationId}
                    onClick={() => {
                      onSelectSession(session);
                      onClose();
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left outline-none interactive-surface disabled:cursor-default disabled:opacity-70"
                  >
                    <SidebarSessionSummary session={session} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {loadingMore && (
          <div role="status" className="flex items-center justify-center gap-2.5 py-3 type-caption text-muted-foreground">
            <PillLoader size={18} />
            <span>Loading more sessions</span>
          </div>
        )}
        {hasMore && !loadingMore && (
          <div className="px-2 py-2">
            <button
              type="button"
              onClick={loadNextPage}
              className="flex w-full items-center justify-center gap-2 rounded-sm py-1.5 type-caption text-muted-foreground transition-colors outline-none interactive-surface hover:text-foreground"
            >
              <PillLoader size={14} />
              <span>Show more sessions ({visibleItems.length} of {filteredItems.length})</span>
            </button>
          </div>
        )}
        {!hasMore && shown > 0 && total > shown && (
          <p className="px-2 py-3 type-hint normal-case tracking-normal text-muted-foreground">
            Showing the {shown} most pressing of {total}
          </p>
        )}
      </div>
    </Modal>
  );
}
