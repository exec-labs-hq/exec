import type { NotificationView } from '../model/notification-types.js';
import { NotificationRow } from './NotificationRow.js';

/** The one container for inbox rows, so Home and the full page cannot drift apart. */
export function NotificationList({ views, dense = false, onOpen, onDismiss }: {
  views: NotificationView[];
  dense?: boolean;
  onOpen: (view: NotificationView) => void;
  onDismiss?: (id: string) => void;
}): React.JSX.Element {
  return (
    <ul className="overflow-hidden rounded-card border border-border">
      {views.map((view) => (
        <NotificationRow key={view.id} view={view} dense={dense} onOpen={onOpen} onDismiss={onDismiss} />
      ))}
    </ul>
  );
}
