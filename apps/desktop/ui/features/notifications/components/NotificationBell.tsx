import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { NotificationGlyph } from '../../../components/icons/index.js';
import { badgeLabel } from '../model/notification-types.js';
import { useNotifications } from '../runtime/useNotifications.js';

/** Chrome navigation control for the unread notification count. */
export function NotificationBell({ active, onOpen }: { active: boolean; onOpen: () => void }): React.JSX.Element {
  const { summary } = useNotifications();
  const badge = badgeLabel(summary.unread);
  const label = badge ? `Notifications, ${summary.unread} unread` : 'Notifications';
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <button
        type="button"
        className={`relative flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground ${active ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
        aria-label={label}
        aria-pressed={active}
        onClick={onOpen}
      >
        <Icon icon={NotificationGlyph} size="sm" color="inherit" />
        {badge && <span aria-live="polite" className="pointer-events-none absolute -right-0.5 -top-0.5 flex min-w-[13px] items-center justify-center rounded-full bg-primary px-[3px] text-[9px] font-medium leading-[13px] text-primary-foreground">{badge}</span>}
      </button>
    </Tooltip>
  );
}
