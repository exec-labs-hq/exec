import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';

import { shortAgo, type NotificationView } from '../model/notification-types.js';

/** Shared dense and full inbox row. */
export function NotificationRow({ view, dense = false, onOpen, onDismiss }: {
  view: NotificationView;
  dense?: boolean;
  onOpen: (view: NotificationView) => void;
  onDismiss?: (id: string) => void;
}): React.JSX.Element {
  return (
    <li className={`flex items-start gap-3 border-b border-border px-3.5 last:border-b-0 ${dense ? 'py-2' : 'py-2.5'} ${view.resolved ? 'opacity-60' : ''}`}>
      <span aria-hidden="true" className="mt-[7px] flex h-1.5 w-1.5 shrink-0 items-center">{view.unread && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2"><span className="truncate text-[12.5px] font-medium text-foreground">{view.title}</span><span className="shrink-0 text-[10.5px] text-muted-foreground">{view.sourceLabel}</span></span>
        <span className={`mt-0.5 flex min-w-0 items-center gap-2 text-[11.5px] text-muted-foreground ${dense ? '' : 'flex-wrap'}`}><StatusDot variant={view.tone} label={view.headline} />{view.headline}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        <span className="text-[11px] text-muted-foreground">{shortAgo(view.occurredAtMs)}</span>
        {view.action && <Button label={dense ? 'Open' : view.action.label} variant="secondary" size="sm" onClick={() => onOpen(view)} />}
        {!dense && onDismiss && <Button label="Dismiss" variant="ghost" size="sm" onClick={() => onDismiss(view.id)} />}
      </span>
    </li>
  );
}
