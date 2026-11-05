import { createContext, useContext, useMemo, type ReactNode } from 'react';

import type { InboxFilter, NotificationSummary } from '../model/contracts.js';
import { notificationView, type NotificationView } from '../model/notification-types.js';
import { EMPTY_SUMMARY, useInbox } from './useInbox.js';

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
  /** Resolves true once the write is saved, false after a failure re-read the inbox. */
  markAllRead: () => Promise<boolean>;
  dismiss: (id: string) => void;
}

const FALLBACK: NotificationState = {
  rows: [], summary: EMPTY_SUMMARY, loading: false, error: null,
  filter: { kind: 'all' }, setFilter: () => undefined, hasMore: false,
  loadMore: () => undefined, refresh: () => undefined,
  markAllRead: () => Promise.resolve(true), dismiss: () => undefined,
};
const NotificationContext = createContext<NotificationState>(FALLBACK);

/** Shares the authoritative inbox snapshot across Console surfaces. */
export function NotificationProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const inbox = useInbox();
  const value = useMemo<NotificationState>(() => {
    const { raw, ...rest } = inbox;
    return { ...rest, rows: raw.map(notificationView) };
  }, [inbox]);
  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useNotifications(): NotificationState {
  return useContext(NotificationContext);
}
