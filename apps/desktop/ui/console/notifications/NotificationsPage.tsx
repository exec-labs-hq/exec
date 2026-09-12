/**
 * The inbox.
 *
 * Built from the Loops surfaces on purpose - the same column, header, toolbar,
 * pills, and bordered list - because it is the same destination language. A
 * second visual vocabulary for a second list is how an application stops
 * feeling like one application.
 *
 * Opening this page marks what is on it read: being here *is* seeing them. The
 * rows stay, and anything unresolved stays marked unresolved, because reading
 * about a problem is not the same as it ending.
 */
import { useEffect } from 'react';
import {
  LoopsHeader,
  LoopsScreen,
  Pill,
  Toolbar,
  COLUMN,
} from '../loops/loop-surfaces.js';
import {
  dayBand,
  sourceTitle,
  type NotificationView,
} from '../../shared/notification-types.js';
import { NotificationGlyph } from '../../shared/icons.js';
import { SettingsHeader } from '../settings/SettingsPrimitives.js';
import { NotificationRow } from './NotificationRow.js';
import { NotificationListSkeleton } from '../../shared/skeletons/index.js';
import { useNotifications } from './useNotifications.js';

/** The producers a person can filter by. Fixed order, so the row does not
 *  reshuffle as notifications arrive; a source with nothing in it is simply
 *  empty when chosen. */
const SOURCES = ['loops', 'plans'] as const;

export function NotificationsPage({
  onOpen,
  embedded = false,
}: {
  onOpen: (view: NotificationView) => void;
  embedded?: boolean;
}): React.JSX.Element {
  const {
    rows,
    summary,
    loading,
    error,
    filter,
    setFilter,
    hasMore,
    loadMore,
    markAllRead,
    dismiss,
  } = useNotifications();

  // Once per visit, and only once: re-running on every list change would fight
  // the poll and mark rows read that arrived while somebody was reading.
  //
  // Leaving puts the filter back, because the snapshot is shared: a person who
  // filtered to Plans here and then went Home must not find Home quietly
  // showing only plans.
  useEffect(() => {
    markAllRead();
    return () => setFilter({ kind: 'all' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const bands = groupByDay(rows);

  const content = (
    <div className={embedded ? 'w-full' : COLUMN}>
      {embedded ? (
        <SettingsHeader
          id="settings-section-heading"
          title="Notifications"
          description="What happened while you were not looking, and what still needs you."
          icon={NotificationGlyph}
        />
      ) : (
        <LoopsHeader
          title="Notifications"
          subtitle="What happened while you were not looking, and what still needs you."
        />
      )}
      <div className={embedded ? 'mt-6' : ''}>
        <Toolbar>
          <Pill
            label="All"
            selected={filter.kind === 'all'}
            onSelect={() => setFilter({ kind: 'all' })}
          />
          <Pill
            label="Needs action"
            count={Object.values(summary?.openBySource ?? {}).reduce((total, count) => total + count, 0)}
            selected={filter.kind === 'needs_action'}
            onSelect={() => setFilter({ kind: 'needs_action' })}
          />
          {SOURCES.map((source) => (
            <Pill
              key={source}
              label={sourceTitle(source)}
              count={summary?.openBySource?.[source] ?? 0}
              selected={filter.kind === 'source' && filter.source === source}
              onSelect={() => setFilter({ kind: 'source', source })}
            />
          ))}
          <span className="ml-auto">
            <button
              type="button"
              className="rounded-sm px-1 text-[12.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
              onClick={markAllRead}
            >
              Mark all as read
            </button>
          </span>
        </Toolbar>
      </div>

      {error && (
        <p role="alert" className="mb-3 mt-4 rounded-card border border-border bg-card/40 px-3.5 py-2.5 text-[12.5px] text-muted-foreground">
          {error}
        </p>
      )}

      {loading && rows.length === 0 ? (
        <div className="mt-4" aria-busy="true">
          <NotificationListSkeleton count={5} />
        </div>
      ) : rows.length === 0 ? (
        <p className="mt-4 rounded-card border border-border bg-card/40 px-4 py-10 text-center text-[12.5px] text-muted-foreground">
          Nothing needs your attention.
        </p>
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          {bands.map(([band, items]) => (
            <section key={band} aria-label={band}>
              <h2 className="mb-1.5 text-[11px] uppercase tracking-[0.05em] text-muted-foreground">
                {band}
              </h2>
              <ul className={`overflow-hidden rounded-card border border-border ${embedded ? 'bg-card/60 divide-y divide-border' : ''}`}>
                {items.map((view) => (
                  <NotificationRow
                    key={view.id}
                    view={view}
                    onOpen={onOpen}
                    onDismiss={dismiss}
                  />
                ))}
              </ul>
            </section>
          ))}
          {hasMore && (
            <button
              type="button"
              className="mx-auto rounded-sm px-2 py-1 text-[12px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
              onClick={loadMore}
            >
              Show older
            </button>
          )}
        </div>
      )}
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <LoopsScreen>
      {content}
    </LoopsScreen>
  );
}

/**
 * Group into day bands while keeping the list's own order.
 *
 * The order is decided natively - what needs somebody first, oldest of those
 * first - and regrouping must not quietly re-sort it. So bands appear in the
 * order their first row does, which is why this is not a date sort.
 */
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
