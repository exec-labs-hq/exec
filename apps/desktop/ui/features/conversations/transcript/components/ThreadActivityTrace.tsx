import { Icon } from '@astryxdesign/core/Icon';
import { useState } from 'react';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import { THREAD_ACTIVITY_STATUS, type ThreadActivityTraceProps } from '../model/thread-primitives.js';

/** Expandable, structured activity supplied by a harness or current event stream. */
export function ThreadActivityTrace({
  label = 'Activity',
  entries,
  defaultExpanded = true,
}: ThreadActivityTraceProps): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const working = entries.some((entry) => entry.status === 'working');
  const status = working ? THREAD_ACTIVITY_STATUS.working : THREAD_ACTIVITY_STATUS[entries.at(-1)?.status ?? 'completed'];

  if (entries.length === 0) return null;

  return (
    <section className="w-full min-w-0 max-w-full" aria-label={label}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
        className="group flex items-center gap-2 rounded-sm px-1.5 py-1 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden="true" className={`size-1.5 rounded-pill ${status.tone}`} />
        <span className="type-button text-foreground">{working ? 'Working' : label}</span>
        <span className="type-hint normal-case tracking-normal text-muted-foreground">{entries.length}</span>
        <span className={`text-muted-foreground transition-transform duration-(--duration-fast) ${expanded ? 'rotate-180' : ''}`}>
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
      </button>

      {expanded && (
        <div className="ml-2.5 border-l border-border pl-3">
          {entries.map((entry) => {
            const entryStatus = THREAD_ACTIVITY_STATUS[entry.status];
            return (
              <div key={entry.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 py-1.5">
                <span aria-hidden="true" className={`mt-1.5 size-1.5 rounded-pill ${entryStatus.tone}`} />
                <div className="min-w-0">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="type-button text-foreground">{entry.label}</span>
                    {entry.detail && <span className="type-caption min-w-0 text-muted-foreground">{entry.detail}</span>}
                  </div>
                  {entry.result && (
                    <pre className="mt-1 max-h-80 overflow-auto rounded-sm border border-border bg-sidebar px-2.5 py-1.5 type-mono text-muted-foreground break-words [overflow-wrap:anywhere] [word-break:break-word] whitespace-pre-wrap">
                      {entry.result}
                    </pre>
                  )}
                </div>
                <span className="type-hint whitespace-nowrap normal-case tracking-normal text-muted-foreground">{entry.metadata ?? entryStatus.label}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
