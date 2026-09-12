/**
 * Notifications on Home.
 *
 * Home's job is to start work and to say what is waiting. This replaced a list
 * of recent Projects, which the sidebar already carried - the same list twice -
 * and it absorbed the separate "needs attention" panel, which was the same
 * information in a second place.
 *
 * Four rows, then a way out to the whole inbox. A section that grows without a
 * limit turns Home into a queue, and a section that is always here saying
 * "nothing to see" is a section people stop reading - so when there is nothing,
 * this is one quiet line.
 */
import { SectionHeading } from '../loops/loop-surfaces.js';
import type { NotificationView } from '../../shared/notification-types.js';
import { NotificationRow } from './NotificationRow.js';
import { NotificationListSkeleton } from '../../shared/skeletons/index.js';
import { HOME_ROWS, useNotifications } from './useNotifications.js';

export function NotificationInbox({
  onOpen,
  onViewAll,
}: {
  onOpen: (view: NotificationView) => void;
  onViewAll: () => void;
}): React.JSX.Element {
  const { rows, summary, loading } = useNotifications();
  const visible = rows.slice(0, HOME_ROWS);

  return (
    <section className="mt-9" aria-labelledby="home-notifications-heading">
      <SectionHeading title="Notifications">
        <button
          type="button"
          id="home-notifications-heading-action"
          className="rounded-sm px-1 text-[12px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
          onClick={onViewAll}
        >
          See all notifications
          {summary.unread > 0 && (
            <span
              className="ml-1.5 text-foreground"
              // Announced when it changes, so somebody not looking at Home
              // still learns that something started waiting for them.
              aria-live="polite"
            >
              {summary.unread}
            </span>
          )}
        </button>
      </SectionHeading>
      {loading && visible.length === 0 ? (
        <NotificationListSkeleton count={3} dense />
      ) : visible.length === 0 ? (
        <p className="border-t border-border py-3 text-[12px] text-muted-foreground">
          Nothing needs your attention.
        </p>
      ) : (
        <ul className="overflow-hidden rounded-card border border-border">
          {visible.map((view) => (
            <NotificationRow key={view.id} view={view} dense onOpen={onOpen} />
          ))}
        </ul>
      )}
    </section>
  );
}
