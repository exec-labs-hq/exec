import { NotificationSourceToken } from './NotificationSourceToken.js';
import { shortAgo, type NotificationView } from '../model/notification-types.js';

interface NotificationRowProps {
  view: NotificationView;
  dense?: boolean;
  onOpen: (view: NotificationView) => void;
  onDismiss?: (id: string) => void;
}

/**
 * One inbox line.
 *
 * The whole row is the open target: the button stretches over it, so hover and
 * focus read as one surface. Dismiss sits above that layer as its own control.
 * A resolved row is muted in text only, never by fading its controls.
 */
export function NotificationRow({ view, dense = false, onOpen, onDismiss }: NotificationRowProps): React.JSX.Element {
  const openable = view.action !== null;
  const strong = view.resolved ? 'text-muted-foreground' : 'text-foreground';
  return (
    <li className={`group relative flex items-center gap-3 border-b border-border px-4 last:border-b-0 ${dense ? 'py-2.5' : 'py-3'} ${openable ? 'interactive-surface' : ''}`}>
      <button
        type="button"
        disabled={!openable}
        onClick={() => onOpen(view)}
        className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring disabled:cursor-default"
      >
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className={`truncate text-[12.5px] ${strong} ${view.unread ? 'font-semibold' : 'font-medium'}`}>{view.title}</span>
            <NotificationSourceToken label={view.sourceLabel} />
            {view.resolved && <span className="shrink-0 text-[10.5px] text-muted-foreground">Resolved</span>}
          </span>
          <span className={`mt-0.5 block text-[11.5px] text-muted-foreground ${dense ? 'truncate' : 'line-clamp-2'}`}>{view.headline}</span>
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground">{shortAgo(view.occurredAtMs)}</span>
        {view.action && (
          <span className={`shrink-0 rounded-sm border border-border bg-card px-2.5 py-1 text-[11.5px] font-medium group-hover:bg-muted ${strong}`}>
            {view.action.label}
          </span>
        )}
      </button>
      {!dense && onDismiss && (
        <button
          type="button"
          onClick={() => onDismiss(view.id)}
          className="relative z-10 shrink-0 rounded-sm px-2 py-1 text-[11.5px] text-muted-foreground outline-none interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          Dismiss
        </button>
      )}
    </li>
  );
}
