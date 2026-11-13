import { Icon } from '@astryxdesign/core/Icon';

import { ClockGlyph } from '../../../components/icons/index.js';
import type { LoopRunEvent } from '../model/run-page.js';
import { SECTION_LABEL } from './LoopSurfaceState.js';

export function LoopRunTimeline({ events }: { events: readonly LoopRunEvent[] }): React.JSX.Element {
  return (
    <section className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
      <div className="flex items-center gap-2 bg-muted/20 px-4 py-2.5">
        <span className="flex text-muted-foreground">
          <Icon icon={ClockGlyph} size="xsm" color="inherit" />
        </span>
        <h2 className={SECTION_LABEL}>Timeline</h2>
      </div>
      {events.length === 0 ? (
        <p className="px-4 py-3.5 text-[12px] text-muted-foreground">No events recorded yet.</p>
      ) : (
        <ol className="divide-y divide-border/60">
          {events.map((event, index) => (
            <li key={`${event.atMs}:${index}`} className="flex items-start gap-3.5 px-4 py-2.5 text-[12.5px]">
              <span aria-hidden="true" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary/80" />
              <time
                dateTime={new Date(event.atMs).toISOString()}
                className="shrink-0 font-mono text-[11.5px] tabular-nums text-muted-foreground"
              >
                {new Date(event.atMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
              </time>
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-foreground">
                {event.text}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
