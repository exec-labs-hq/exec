import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  PAGE_SIZE,
  notificationDismiss,
  notificationList,
  notificationSummary,
  notificationsMarkRead,
} from '../api.js';
import { showErrorToast } from '../../../components/toast.js';
import { on } from '../../../platform/tauri/events.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import type { InboxFilter, Notification, NotificationSummary } from '../model/contracts.js';

const POLL_MS = 60_000;
export const EMPTY_SUMMARY: NotificationSummary = { unread: 0, openBySource: {} };
const ALL: InboxFilter = { kind: 'all' };

const sameFilter = (a: InboxFilter, b: InboxFilter): boolean =>
  a.kind === b.kind && (a.kind !== 'source' || (b.kind === 'source' && a.source === b.source));

type Read = { rows: Notification[]; hasMore: boolean; pages: number };
type Op = { kind: 'refresh' | 'more' };

/** Read `pages` pages from the top, stopping at the first short one or when `alive` turns false. */
async function readPages(filter: InboxFilter, pages: number, alive: () => boolean): Promise<Notification[]> {
  const rows: Notification[] = [];
  for (let page = 0; page < pages && alive(); page += 1) {
    const last = rows[rows.length - 1];
    const batch = await notificationList(
      filter,
      last && { occurredAtMs: last.occurredAtMs, id: last.id },
    );
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return rows;
}

/**
 * The inbox snapshot for one filter: rows, counts, paging, and the person's own writes.
 *
 * One read runs at a time. A poll, event or write completion that arrives
 * meanwhile is coalesced into a single follow-up refresh, and a Show older
 * click that arrives meanwhile waits for it. A read commits rows, counts and
 * page count together, after one check that the filter and the hook are still
 * the ones it started for and that no local write happened since it began.
 */
export function useInbox() {
  const [rows, setRows] = useState<Notification[]>([]);
  const [summary, setSummary] = useState<NotificationSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilterState] = useState<InboxFilter>(ALL);
  const [hasMore, setHasMore] = useState(false);
  const filterRef = useRef<InboxFilter>(ALL);
  const mounted = useRef(true);
  const scope = useRef(0); // bumped by a filter change and by unmount
  const writes = useRef(0); // bumped when a local write starts or settles
  const active = useRef<Op | null>(null);
  const pending = useRef({ refresh: false, more: false });
  const pages = useRef(1);
  const rowsRef = useRef<Notification[]>([]);

  const setFilter = useCallback((next: InboxFilter) => {
    setFilterState((current) => (sameFilter(current, next) ? current : next));
  }, []);

  const startRef = useRef<(kind: Op['kind']) => void>(() => undefined);
  const start = useCallback((kind: Op['kind']) => {
    if (!mounted.current) return;
    const op: Op = { kind };
    const mine = scope.current;
    const wrote = writes.current;
    const target = filterRef.current;
    const alive = () => scope.current === mine;
    active.current = op;
    const read = async (): Promise<Read | null> => {
      if (kind === 'refresh') {
        const wanted = pages.current;
        const next = await readPages(target, wanted, alive);
        return { rows: next, hasMore: next.length === wanted * PAGE_SIZE, pages: Math.max(1, Math.ceil(next.length / PAGE_SIZE)) };
      }
      const base = rowsRef.current;
      const last = base[base.length - 1];
      if (!last) return null;
      const batch = await notificationList(target, { occurredAtMs: last.occurredAtMs, id: last.id });
      const seen = new Set(base.map((row) => row.id));
      return { rows: [...base, ...batch.filter((row) => !seen.has(row.id))], hasMore: batch.length === PAGE_SIZE, pages: pages.current + 1 };
    };
    void (async () => {
      try {
        const [result, counts] = await Promise.all([read(), notificationSummary()]);
        if (!alive()) return;
        if (writes.current !== wrote) {
          pending.current.refresh = true; // the read predates a local write; read again
        } else if (result) {
          pages.current = result.pages;
          rowsRef.current = result.rows;
          setRows(result.rows);
          setHasMore(result.hasMore);
          setSummary(counts);
          setError(null);
        }
      } catch (cause) {
        if (!alive()) return;
        setError(errorMessage(cause, "Couldn't load notifications. Try again."));
      }
      if (!alive()) return;
      active.current = null;
      setLoading(false);
      const queued = pending.current;
      if (queued.refresh) {
        queued.refresh = false;
        startRef.current('refresh');
      } else if (queued.more) {
        queued.more = false;
        startRef.current('more');
      }
    })();
  }, []);
  startRef.current = start;

  const refresh = useCallback(() => {
    if (!mounted.current) return;
    if (active.current) pending.current.refresh = true;
    else start('refresh');
  }, [start]);

  const loadMore = useCallback(() => {
    if (!active.current) start('more');
    else if (active.current.kind === 'refresh') pending.current.more = true;
  }, [start]);

  // A new filter starts from its first page, with nothing from the previous one.
  useEffect(() => {
    mounted.current = true;
    filterRef.current = filter;
    scope.current += 1;
    active.current = null;
    pending.current = { refresh: false, more: false };
    pages.current = 1;
    rowsRef.current = [];
    setRows([]);
    setHasMore(false);
    setLoading(true);
    start('refresh');
    return () => { mounted.current = false; scope.current += 1; };
  }, [filter, start]);

  useEffect(() => {
    const timer = window.setInterval(refresh, POLL_MS);
    const subscription = on('exec://notifications-changed', refresh);
    return () => {
      window.clearInterval(timer);
      void subscription.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [refresh]);

  /** Optimistic, and true to the server: a failed write re-reads instead of guessing. */
  const markAllRead = useCallback(async (): Promise<boolean> => {
    if (!mounted.current) return false;
    const now = Date.now();
    writes.current += 1;
    setSummary((previous) => ({ ...previous, unread: 0 }));
    const mark = (previous: Notification[]) =>
      previous.map((row) => (row.readAtMs === null ? { ...row, readAtMs: now } : row));
    rowsRef.current = mark(rowsRef.current);
    setRows(mark);
    try {
      await notificationsMarkRead();
      writes.current += 1;
      return true;
    } catch {
      writes.current += 1;
      refresh();
      return false;
    }
  }, [refresh]);

  const dismiss = useCallback((id: string) => {
    if (!mounted.current) return;
    const settled = () => { writes.current += 1; refresh(); };
    writes.current += 1;
    rowsRef.current = rowsRef.current.filter((row) => row.id !== id);
    setRows((previous) => previous.filter((row) => row.id !== id));
    void notificationDismiss(id).then(
      settled,
      () => {
        showErrorToast("Couldn't dismiss notification. Try again.", `notifications:dismiss:${id}`);
        settled();
      },
    );
  }, [refresh]);

  return useMemo(
    () => ({ raw: rows, summary, loading, error, filter, setFilter, hasMore, loadMore, refresh, markAllRead, dismiss }),
    [rows, summary, loading, error, filter, setFilter, hasMore, loadMore, refresh, markAllRead, dismiss],
  );
}
