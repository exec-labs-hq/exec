import { shortAgo, type NotificationView } from '../model/notification-types.js';
export function NotificationRow({view, dense = false, onOpen, onDismiss}: {view: NotificationView; dense?: boolean; onOpen: (view: NotificationView) => void; onDismiss?: (id: string) => void}): React.JSX.Element {
  return <li className={`flex items-center gap-3 border-b border-border/60 px-4 last:border-b-0 ${dense ? 'py-2.5' : 'py-3'} ${view.resolved ? 'opacity-60' : ''}`}>
    <button type="button" disabled={!view.action} onClick={() => onOpen(view)} className="interactive-surface group flex min-w-0 flex-1 items-center gap-3 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default">
      <span className="min-w-0 flex-1"><span className="flex min-w-0 items-baseline gap-2"><span className={`truncate text-[12.5px] text-foreground ${view.unread ? 'font-semibold' : 'font-medium'}`}>{view.title}</span><span className="text-[10.5px] text-muted-foreground">{view.sourceLabel}</span>{view.resolved && <span className="text-[10.5px] text-muted-foreground">Resolved</span>}</span><span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">{view.headline}</span></span>
      <span className="shrink-0 text-[11px] text-muted-foreground">{shortAgo(view.occurredAtMs)}</span>
      {view.action && <span className="shrink-0 rounded-sm border border-border bg-card px-2.5 py-1 text-[11.5px] font-medium text-foreground group-hover:bg-muted">{view.action.label}</span>}
    </button>
    {!dense && onDismiss && <button type="button" onClick={() => onDismiss(view.id)} className="shrink-0 rounded-sm px-2 py-1 text-[11.5px] text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Dismiss</button>}
  </li>;
}
