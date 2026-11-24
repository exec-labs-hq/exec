import { Icon } from '@astryxdesign/core/Icon';

import { ChevronRightGlyph } from '../../../components/icons/index.js';
import type { LoopRunEvent } from '../model/run-page.js';
import { formatClock } from '../model/run-history.js';
import { LOOP_CARD } from './LoopCardGroup.js';

/** What the Console did around a Run (queued, prepared, started, finished). Collapsed unless asked for. */
export function LoopRunTimeline({
  events,
  defaultOpen = false,
}: {
  events: readonly LoopRunEvent[];
  defaultOpen?: boolean;
}): React.JSX.Element {
  return (
    <details className={`group ${LOOP_CARD}`} open={defaultOpen}>
      <summary className="flex h-9 cursor-pointer list-none items-center gap-2 px-3.5 outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden="true"
          className="flex shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-open:rotate-90"
        >
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
        <h2 className="type-hint normal-case tracking-normal text-muted-foreground">Activity</h2>
        <span className="ml-auto type-hint normal-case tracking-normal tabular-nums text-muted-foreground">
          {events.length} {events.length === 1 ? 'event' : 'events'}
        </span>
      </summary>
      {events.length === 0 ? (
        <p className="border-t border-border px-3.5 py-3 type-caption text-muted-foreground">No events recorded yet.</p>
      ) : (
        <ol className="divide-rows border-t border-border">
          {events.map((event, index) => (
            <li key={`${event.atMs}:${index}`} className="flex items-start gap-3 px-3.5 py-2.5 type-caption">
              <time
                dateTime={new Date(event.atMs).toISOString()}
                className="w-14 shrink-0 type-hint normal-case tracking-normal tabular-nums text-muted-foreground"
              >
                {formatClock(event.atMs)}
              </time>
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-foreground">{event.text}</span>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
