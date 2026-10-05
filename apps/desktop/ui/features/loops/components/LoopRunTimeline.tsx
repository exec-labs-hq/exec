import type { LoopRunEvent } from '../model/run-page.js';
import { Panel } from './LoopSurfaceCards.js';

export function LoopRunTimeline({ events }: { events: readonly LoopRunEvent[] }): React.JSX.Element {
  return (
    <Panel title="Timeline">
      {events.length === 0 ? <p className="px-3.5 py-3 text-[12px] text-muted-foreground">No events recorded yet.</p> : (
        <ol className="divide-y divide-border">
          {events.map((event, index) => <li key={`${event.atMs}:${index}`} className="flex items-start gap-4 px-3.5 py-2.5 text-[12px]">
            <time dateTime={new Date(event.atMs).toISOString()} className="shrink-0 font-mono text-muted-foreground">{new Date(event.atMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time>
            <span className="min-w-0 whitespace-pre-wrap break-words text-foreground">{event.text}</span>
          </li>)}
        </ol>
      )}
    </Panel>
  );
}
