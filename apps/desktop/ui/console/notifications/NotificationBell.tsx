/**
 * The bell in the window chrome.
 *
 * A button that goes somewhere, not a popover. Everything else in this chrome
 * with a list behind it is a destination, Back already works, and a panel is a
 * place people read things and then cannot find them again.
 *
 * The count is unread, so it can reach zero. A badge that counted open problems
 * would sit there for as long as a problem takes to solve, and a badge that
 * never clears is a badge people stop seeing.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { NotificationGlyph } from '../../shared/icons.js';
import { badgeLabel } from '../../shared/notification-types.js';
import { useNotifications } from './useNotifications.js';

export function NotificationBell({
  active,
  onOpen,
}: {
  active: boolean;
  onOpen: () => void;
}): React.JSX.Element {
  const { summary } = useNotifications();
  const badge = badgeLabel(summary.unread);
  const label = badge
    ? `Notifications, ${summary.unread} unread`
    : 'Notifications';

  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <button
        type="button"
        className={`relative flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground ${
          active ? 'bg-muted text-foreground' : 'text-muted-foreground'
        }`}
        aria-label={label}
        aria-pressed={active}
        onClick={onOpen}
      >
        <Icon icon={NotificationGlyph} size="sm" color="inherit" />
        {badge && (
          // Announced when it changes, so somebody looking elsewhere in the
          // window still learns something arrived. Never re-announced on a poll
          // that found the same number.
          <span
            aria-live="polite"
            className="pointer-events-none absolute -right-0.5 -top-0.5 flex min-w-[13px] items-center justify-center rounded-full bg-primary px-[3px] text-[9px] font-medium leading-[13px] text-primary-foreground"
          >
            {badge}
          </span>
        )}
      </button>
    </Tooltip>
  );
}
