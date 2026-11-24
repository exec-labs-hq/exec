import { useEffect } from 'react';

import { COLUMN, LoopsHeader, LoopsScreen, Pill, Toolbar } from '../../loops/public.js';
import { SettingsHeader } from '../../settings/primitives/public.js';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { NotificationGlyph } from '../../../components/icons/index.js';
import { NotificationListSkeleton } from '../../../components/skeletons/index.js';
import { showErrorToast } from '../../../components/toast.js';
import { NotificationList } from '../components/NotificationList.js';
import { dayBand, openCount, sourceTitle, type NotificationView } from '../model/notification-types.js';
import { useMarkReadWhileOpen } from '../runtime/useMarkReadWhileOpen.js';
import { useNotifications } from '../runtime/useNotifications.js';

/** Producers with their own tab, in the order they appear. */
const SOURCES = ['loops', 'personal'] as const;
const SUBTITLE = 'What happened while you were not looking, and what still needs you.';

/** Full inbox. While it is open, whatever is unread is marked read. */
export function NotificationsPage({ onOpen, embedded = false }: { onOpen: (view: NotificationView) => void; embedded?: boolean }): React.JSX.Element {
  const { rows, summary, loading, error, filter, setFilter, hasMore, loadMore, refresh, markAllRead, dismiss } = useNotifications();
  useMarkReadWhileOpen(summary.unread, markAllRead);
  useEffect(() => () => setFilter({ kind: 'all' }), [setFilter]);
  const needsAction = Object.values(summary.openBySource).reduce((total, count) => total + count, 0);

  const content = <div className={embedded ? 'w-full' : COLUMN}>
    {embedded
      ? <SettingsHeader id="settings-section-heading" title="Notifications" description={SUBTITLE} icon={NotificationGlyph} />
      : <LoopsHeader title="Notifications" subtitle={SUBTITLE} />}
    <div className={embedded ? 'mt-6' : ''}><Toolbar>
      <Pill label="All" selected={filter.kind === 'all'} onSelect={() => setFilter({ kind: 'all' })} />
      <Pill label="Needs action" count={needsAction} selected={filter.kind === 'needs_action'} onSelect={() => setFilter({ kind: 'needs_action' })} />
      {SOURCES.map((source) => (
        <Pill key={source} label={sourceTitle(source)} count={openCount(summary, source)} selected={filter.kind === 'source' && filter.source === source} onSelect={() => setFilter({ kind: 'source', source })} />
      ))}
      <span className="ml-auto">
        <button
          type="button"
          className="rounded-sm px-1 text-[12.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground"
          onClick={() => {
            void markAllRead().then((ok) => {
              if (!ok) showErrorToast("Couldn't mark notifications as read. Try again.", 'notifications:mark-read');
            });
          }}
        >
          Mark all as read
        </button>
      </span>
    </Toolbar></div>
    {error && <ErrorNotice title={error} action={{ label: 'Try again', onClick: refresh }} />}
    {loading && rows.length === 0
      ? <div className="mt-4" aria-busy="true"><NotificationListSkeleton count={5} /></div>
      : rows.length === 0
        ? <EmptyStateCard variant="hero" icon={NotificationGlyph} title="Nothing needs your attention" description="Notifications from tasks and loops will appear here." className="mt-4" />
        : <div className="mt-4 flex flex-col gap-4">
          {groupByDay(rows).map(([band, items]) => (
            <section key={band} aria-label={band}>
              <h2 className="mb-1.5 text-[11.5px] font-medium text-muted-foreground">{band}</h2>
              <NotificationList views={items} onOpen={onOpen} onDismiss={dismiss} />
            </section>
          ))}
          {hasMore && <button type="button" className="mx-auto rounded-sm px-2 py-1 text-[12px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground" onClick={loadMore}>Show older</button>}
        </div>}
  </div>;
  return embedded ? content : <LoopsScreen>{content}</LoopsScreen>;
}

/** Rows arrive newest first, so bands come out in order: Today, Yesterday, Earlier. */
function groupByDay(rows: NotificationView[]): [string, NotificationView[]][] {
  const bands = new Map<string, NotificationView[]>();
  for (const row of rows) {
    const band = dayBand(row.occurredAtMs);
    const existing = bands.get(band);
    if (existing) existing.push(row);
    else bands.set(band, [row]);
  }
  return [...bands.entries()];
}
