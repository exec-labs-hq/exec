import { SectionHeading } from '../../loops/public.js';
import type { NotificationView } from '../model/notification-types.js';
import { HOME_ROWS, useNotifications } from '../runtime/useNotifications.js';
import { NotificationListSkeleton } from '../../../components/skeletons/index.js';
import { NotificationRow } from './NotificationRow.js';

/** Bounded notification preview embedded on Home. */
export function NotificationInbox({ onOpen, onViewAll }: { onOpen: (view: NotificationView) => void; onViewAll: () => void }): React.JSX.Element {
  const { rows, summary, loading } = useNotifications();
  const visible = rows.slice(0, HOME_ROWS);
  return (
    <section className="mt-9" aria-labelledby="home-notifications-heading">
      <SectionHeading title="Notifications">
        <button type="button" id="home-notifications-heading-action" className="rounded-sm px-1 text-[12px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground" onClick={onViewAll}>
          See all notifications
          {summary.unread > 0 && <span className="ml-1.5 text-foreground" aria-live="polite">{summary.unread}</span>}
        </button>
      </SectionHeading>
      {loading && visible.length === 0 ? <NotificationListSkeleton count={3} dense /> : visible.length === 0 ? <p className="border-t border-border py-3 text-[12px] text-muted-foreground">Nothing needs your attention.</p> : <ul className="overflow-hidden rounded-card border border-border">{visible.map((view) => <NotificationRow key={view.id} view={view} dense onOpen={onOpen} />)}</ul>}
    </section>
  );
}
