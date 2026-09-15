/**
 * One snapshot of the inbox, shared by every surface that shows it.
 *
 * The bell, Home, the page, and the sidebar rails read the same state from the
 * same provider, so they cannot disagree about a number a person is looking at
 * in two places at once. A second fetcher would be a second answer.
 *
 * Refresh is event-driven with a slow poll behind it: the native side emits
 * when something changes, and the poll is the floor that keeps the badge honest
 * if an event is ever missed. Nothing here holds a subscription open per row.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { listen } from '@tauri-apps/api/event';
import * as ipc from '../../shared/ipc.js';
import { errorMessage } from '../../shared/operations.js';
import {
  notificationView,
  type InboxFilter,
  type Notification,
  type NotificationSummary,
  type NotificationView,
} from '../../shared/notification-types.js';

/** Slow on purpose. Events do the work; this only catches a missed one. */
const POLL_MS = 60_000;

/** What Home shows. Enough to be useful, few enough to stay a summary. */
export const HOME_ROWS = 4;

interface NotificationState {
  /** The current page, newest-relevant first, already presented. */
  rows: NotificationView[];
  summary: NotificationSummary;
  loading: boolean;
  error: string | null;
  filter: InboxFilter;
  setFilter: (filter: InboxFilter) => void;
  hasMore: boolean;
  loadMore: () => void;
  refresh: () => void;
  markAllRead: () => void;
  dismiss: (id: string) => void;
}

const FALLBACK: NotificationState = {
  rows: [],
  summary: { unread: 0, openBySource: {} },
  loading: false,
  error: null,
  filter: { kind: 'all' },
  setFilter: () => undefined,
  hasMore: false,
  loadMore: () => undefined,
  refresh: () => undefined,
  markAllRead: () => undefined,
  dismiss: () => undefined,
};

const NotificationContext = createContext<NotificationState>(FALLBACK);

export function NotificationProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [raw, setRaw] = useState<Notification[]>([]);
  const [summary, setSummary] = useState<NotificationSummary>(FALLBACK.summary);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<InboxFilter>({ kind: 'all' });
  const [hasMore, setHasMore] = useState(false);
  /** Rising on every load, so a slow response from an old filter cannot
   *  overwrite the list somebody is looking at now. */
  const generation = useRef(0);

  const load = useCallback(
    async (next: InboxFilter, append: boolean) => {
      const epoch = ++generation.current;
      if (!append) setLoading(true);
      try {
        const last = raw[raw.length - 1];
        const cursor =
          append && last ? { occurredAtMs: last.occurredAtMs, id: last.id } : undefined;
        const [page, counts] = await Promise.all([
          ipc.notificationList(next, cursor),
          ipc.notificationSummary(),
        ]);
        if (epoch !== generation.current) return;
        setRaw((previous) => (append ? [...previous, ...page] : page));
        setSummary(counts);
        // A full page is the only evidence there may be more. Asking for a
        // count of everything would read the history to render its first page.
        setHasMore(page.length >= 50);
        setError(null);
      } catch (cause) {
        if (epoch !== generation.current) return;
        setError(errorMessage(cause, "Couldn't load notifications. Try again."));
      } finally {
        if (epoch === generation.current) setLoading(false);
      }
    },
    [raw],
  );

  const refresh = useCallback(() => {
    void load(filter, false);
  }, [filter, load]);
  // `refresh` changes whenever the page does, because appending needs the
  // current last row. The event subscription must not: re-subscribing on every
  // poll would tear down and rebuild a listener several times a minute, and a
  // torn-down listener is a missed event.
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;

  useEffect(() => {
    void load(filter, false);
    // Deliberately keyed on the filter alone: `load` closes over the current
    // page so it can append, and reloading whenever the page changes would
    // fetch in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter.kind, filter.kind === 'source' ? filter.source : '']);

  useEffect(() => {
    const timer = window.setInterval(() => latestRefresh.current(), POLL_MS);
    const subscription = listen('exec://notifications-changed', () =>
      latestRefresh.current(),
    );
    return () => {
      window.clearInterval(timer);
      void subscription.then((unlisten) => unlisten());
    };
  }, []);

  const value = useMemo<NotificationState>(
    () => ({
      rows: raw.map(notificationView),
      summary,
      loading,
      error,
      filter,
      setFilter,
      hasMore,
      loadMore: () => void load(filter, true),
      refresh,
      markAllRead: () => {
        // Optimistic, because the badge clearing is the whole point of the
        // gesture and a round trip makes it feel like it failed. The next
        // refresh is authoritative either way.
        setSummary((previous) => ({ ...previous, unread: 0 }));
        setRaw((previous) =>
          previous.map((row) => (row.readAtMs === null ? { ...row, readAtMs: Date.now() } : row)),
        );
        void ipc.notificationsMarkRead().catch(() => refresh());
      },
      dismiss: (id: string) => {
        setRaw((previous) => previous.filter((row) => row.id !== id));
        void ipc
          .notificationDismiss(id)
          .then(() => refresh())
          .catch(() => refresh());
      },
    }),
    [raw, summary, loading, error, filter, hasMore, load, refresh],
  );

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useNotifications(): NotificationState {
  return useContext(NotificationContext);
}
