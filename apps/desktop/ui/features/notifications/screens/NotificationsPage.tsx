import { useEffect } from 'react';

import { COLUMN, LoopsHeader, LoopsScreen, Pill, Toolbar } from '../../loops/public.js';
import { SettingsHeader } from '../../settings/primitives/public.js';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { NotificationGlyph } from '../../../components/icons/index.js';
import { NotificationListSkeleton } from '../../../components/skeletons/index.js';
import { dayBand, sourceTitle, type NotificationView } from '../model/notification-types.js';
import { NotificationRow } from '../components/NotificationRow.js';
import { useNotifications } from '../runtime/useNotifications.js';

const SOURCES = ['loops', 'plans'] as const;

/** Full inbox. Opening marks the current snapshot read exactly once. */
export function NotificationsPage({ onOpen, embedded = false }: { onOpen: (view: NotificationView) => void; embedded?: boolean }): React.JSX.Element {
  const { rows, summary, loading, error, filter, setFilter, hasMore, loadMore, markAllRead, dismiss } = useNotifications();
  useEffect(() => {
    markAllRead();
    return () => setFilter({ kind: 'all' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const content = <div className={embedded ? 'w-full' : COLUMN}>
    {embedded ? <SettingsHeader id="settings-section-heading" title="Notifications" description="What happened while you were not looking, and what still needs you." icon={NotificationGlyph} /> : <LoopsHeader title="Notifications" subtitle="What happened while you were not looking, and what still needs you." />}
    <div className={embedded ? 'mt-6' : ''}><Toolbar>
      <Pill label="All" selected={filter.kind === 'all'} onSelect={() => setFilter({ kind: 'all' })} />
      <Pill label="Needs action" count={Object.values(summary?.openBySource ?? {}).reduce((total, count) => total + count, 0)} selected={filter.kind === 'needs_action'} onSelect={() => setFilter({ kind: 'needs_action' })} />
      {SOURCES.map((source) => <Pill key={source} label={sourceTitle(source)} count={summary?.openBySource?.[source] ?? 0} selected={filter.kind === 'source' && filter.source === source} onSelect={() => setFilter({ kind: 'source', source })} />)}
      <span className="ml-auto"><button type="button" className="rounded-sm px-1 text-[12.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground" onClick={markAllRead}>Mark all as read</button></span>
    </Toolbar></div>
    {error && <p role="alert" className="mb-3 mt-4 rounded-card border border-border bg-card/40 px-3.5 py-2.5 text-[12.5px] text-muted-foreground">{error}</p>}
    {loading && rows.length === 0 ? <div className="mt-4" aria-busy="true"><NotificationListSkeleton count={5} /></div> : rows.length === 0 ? (
      <EmptyStateCard
        variant="hero"
        icon={NotificationGlyph}
        title="Nothing needs your attention"
        description="Notifications from plans and loops will appear here."
        className="mt-4"
      />
    ) : <div className="mt-4 flex flex-col gap-4">
      {groupByDay(rows).map(([band, items]) => <section key={band} aria-label={band}><h2 className="mb-1.5 text-[11.5px] font-medium text-muted-foreground">{band}</h2><ul className={`overflow-hidden rounded-card border border-border ${embedded ? 'bg-card/60 divide-y divide-border' : ''}`}>{items.map((view) => <NotificationRow key={view.id} view={view} onOpen={onOpen} onDismiss={dismiss} />)}</ul></section>)}
      {hasMore && <button type="button" className="mx-auto rounded-sm px-2 py-1 text-[12px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground" onClick={loadMore}>Show older</button>}
    </div>}
  </div>;
  return embedded ? content : <LoopsScreen>{content}</LoopsScreen>;
}

function groupByDay(rows: NotificationView[]): [string, NotificationView[]][] {
  const bands = new Map<string, NotificationView[]>();
  for (const row of rows) {
    const band = dayBand(row.occurredAtMs);
    const existing = bands.get(band);
    if (existing) existing.push(row); else bands.set(band, [row]);
  }
  return [...bands.entries()];
}
