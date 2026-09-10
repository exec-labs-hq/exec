/**
 * One line of the inbox.
 *
 * The same row on Home and on the page, in two densities, because a person who
 * learns the shape on one should not have to learn it again on the other. It is
 * a row and not a card: repeated items are rows, edge to edge, and the border
 * belongs to the list.
 *
 * Nothing here knows what a Loop or a plan is. It renders a presented view, so
 * a new producer inherits this row without touching it.
 */
import { Button } from '@astryxdesign/core/Button';
import { StateMark } from '../loops/loop-ui.js';
import { shortAgo, type NotificationView } from '../../shared/notification-types.js';

export function NotificationRow({
  view,
  dense = false,
  onOpen,
  onDismiss,
}: {
  view: NotificationView;
  /** Home's density: one line, no second sentence, no dismiss. */
  dense?: boolean;
  onOpen: (view: NotificationView) => void;
  onDismiss?: (id: string) => void;
}): React.JSX.Element {
  return (
    <li
      className={`flex items-start gap-3 border-b border-border px-3.5 last:border-b-0 ${
        dense ? 'py-2' : 'py-2.5'
      } ${view.resolved ? 'opacity-60' : ''}`}
    >
      {/* The unread mark is a fact about the row, not a decoration, and it holds
          its space when read so nothing shifts as the list is looked at. */}
      <span aria-hidden="true" className="mt-[7px] flex h-1.5 w-1.5 shrink-0 items-center">
        {view.unread && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate text-[12.5px] font-medium text-foreground">{view.title}</span>
          <span className="shrink-0 text-[10.5px] text-muted-foreground">{view.sourceLabel}</span>
        </span>
        <span
          className={`mt-0.5 flex min-w-0 items-center gap-2 text-[11.5px] text-muted-foreground ${
            dense ? '' : 'flex-wrap'
          }`}
        >
          <StateMark variant={view.tone} label={view.headline} />
        </span>
      </span>

      <span className="flex shrink-0 items-center gap-1.5">
        <span className="text-[11px] text-muted-foreground">{shortAgo(view.occurredAtMs)}</span>
        {view.action && (
          <Button
            label={dense ? 'Open' : view.action.label}
            variant="secondary"
            size="sm"
            onClick={() => onOpen(view)}
          />
        )}
        {/* Dismiss exists so a row can leave. Without it the only way anything
            ever left a list was for something newer to push it off. */}
        {!dense && onDismiss && (
          <Button label="Dismiss" variant="ghost" size="sm" onClick={() => onDismiss(view.id)} />
        )}
      </span>
    </li>
  );
}
