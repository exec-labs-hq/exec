import { shortAgo, type NotificationView } from '../model/notification-types.js';

/** Shared dense and full inbox row with sleek, dot-free modern styling. */
export function NotificationRow({
  view,
  dense = false,
  onOpen,
  onDismiss,
}: {
  view: NotificationView;
  dense?: boolean;
  onOpen: (view: NotificationView) => void;
  onDismiss?: (id: string) => void;
}): React.JSX.Element {
  return (
    <li
      className={`flex items-center justify-between gap-3 border-b border-border/60 px-4 last:border-b-0 transition-colors hover:bg-muted/30 ${
        dense ? 'py-2.5' : 'py-3'
      } ${view.resolved ? 'opacity-60' : ''}`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span
            className={`truncate text-[12.5px] ${
              view.unread ? 'font-semibold text-foreground' : 'font-medium text-foreground/90'
            }`}
          >
            {view.title}
          </span>
          <span className="shrink-0 text-[10.5px] text-muted-foreground">
            {view.sourceLabel}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px]">
          {view.tone === 'error' && (
            <span className="inline-flex items-center rounded-sm bg-destructive/15 px-1.5 py-0.5 text-[10.5px] font-medium text-destructive">
              Error
            </span>
          )}
          {view.tone === 'warning' && (
            <span className="inline-flex items-center rounded-sm bg-warning/15 px-1.5 py-0.5 text-[10.5px] font-medium text-warning">
              Attention
            </span>
          )}
          <span className="truncate text-muted-foreground">
            {view.headline}
          </span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <span className="text-[11px] text-muted-foreground">
          {shortAgo(view.occurredAtMs)}
        </span>
        {view.action && (
          <button
            type="button"
            onClick={() => onOpen(view)}
            className="inline-flex h-6.5 shrink-0 cursor-pointer items-center justify-center rounded-sm border border-border bg-card px-2.5 text-[11.5px] font-medium text-foreground shadow-2xs transition-colors hover:bg-muted hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent/40"
          >
            {dense ? 'Open' : view.action.label}
          </button>
        )}
        {!dense && onDismiss && (
          <button
            type="button"
            onClick={() => onDismiss(view.id)}
            className="inline-flex h-6.5 shrink-0 cursor-pointer items-center justify-center rounded-sm px-2 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Dismiss
          </button>
        )}
      </div>
    </li>
  );
}
