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
import {
  notificationDismiss,
  notificationList,
  notificationSummary,
  notificationsMarkRead,
} from '../api.js';
import { on } from '../../../platform/tauri/events.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import {
  notificationView,
  type InboxFilter,
  type Notification,
  type NotificationSummary,
  type NotificationView,
} from '../model/notification-types.js';

const POLL_MS = 60_000;
export const HOME_ROWS = 4;

export interface NotificationState {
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
  rows: [], summary: { unread: 0, openBySource: {} }, loading: false, error: null,
  filter: { kind: 'all' }, setFilter: () => undefined, hasMore: false,
  loadMore: () => undefined, refresh: () => undefined, markAllRead: () => undefined, dismiss: () => undefined,
};
const NotificationContext = createContext<NotificationState>(FALLBACK);

/** Shares the authoritative inbox snapshot across Console surfaces. */
export function NotificationProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [raw, setRaw] = useState<Notification[]>([]);
  const [summary, setSummary] = useState<NotificationSummary>(FALLBACK.summary);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<InboxFilter>({ kind: 'all' });
  const [hasMore, setHasMore] = useState(false);
  const generation = useRef(0);

  const load = useCallback(async (next: InboxFilter, append: boolean) => {
    const epoch = ++generation.current;
    if (!append) setLoading(true);
    try {
      const last = raw[raw.length - 1];
      const cursor = append && last ? { occurredAtMs: last.occurredAtMs, id: last.id } : undefined;
      const [page, counts] = await Promise.all([notificationList(next, cursor), notificationSummary()]);
      if (epoch !== generation.current) return;
      setRaw((previous) => append ? [...previous, ...page] : page);
      setSummary(counts);
      setHasMore(page.length >= 50);
      setError(null);
    } catch (cause) {
      if (epoch !== generation.current) return;
      setError(errorMessage(cause, "Couldn't load notifications. Try again."));
    } finally {
      if (epoch === generation.current) setLoading(false);
    }
  }, [raw]);

  const refresh = useCallback(() => { void load(filter, false); }, [filter, load]);
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;

  useEffect(() => {
    void load(filter, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter.kind, filter.kind === 'source' ? filter.source : '']);

  useEffect(() => {
    const timer = window.setInterval(() => latestRefresh.current(), POLL_MS);
    const subscription = on('exec://notifications-changed', () => latestRefresh.current());
    return () => {
      window.clearInterval(timer);
      void subscription.then((unlisten) => unlisten());
    };
  }, []);

  const value = useMemo<NotificationState>(() => ({
    rows: raw.map(notificationView), summary, loading, error, filter, setFilter, hasMore,
    loadMore: () => void load(filter, true), refresh,
    markAllRead: () => {
      setSummary((previous) => ({ ...previous, unread: 0 }));
      setRaw((previous) => previous.map((row) => row.readAtMs === null ? { ...row, readAtMs: Date.now() } : row));
      void notificationsMarkRead().catch(() => refresh());
    },
    dismiss: (id: string) => {
      setRaw((previous) => previous.filter((row) => row.id !== id));
      void notificationDismiss(id).then(() => refresh()).catch(() => refresh());
    },
  }), [raw, summary, loading, error, filter, hasMore, load, refresh]);

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useNotifications(): NotificationState {
  return useContext(NotificationContext);
}
