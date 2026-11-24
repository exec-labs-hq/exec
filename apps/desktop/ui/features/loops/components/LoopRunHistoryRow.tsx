import { useId } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronRightGlyph, ClockGlyph, LoopGlyph } from '../../../components/icons/index.js';
import type { LoopRun } from '../model/loop-run.js';
import { loopRunState } from '../model/loop-state.js';
import { formatClock, formatElapsed, runMoment } from '../model/run-history.js';
import { LoopMetaPill } from './LoopCardGroup.js';
import { StatePill } from './LoopSurfaceState.js';

const TRIGGER_LABEL: Readonly<Record<LoopRun['trigger'], string>> = {
  schedule: 'Scheduled',
  manual: 'Manual',
  chat: 'Chat',
};

/** One Run in the history: its result line, how it ended, and when. The whole row opens the Run. */
export function LoopRunHistoryRow({
  run,
  onOpenRun,
}: {
  run: LoopRun;
  onOpenRun?: (id: string) => void;
}): React.JSX.Element {
  const rowId = useId();
  const summaryId = `${rowId}-summary`;
  const elapsedId = `${rowId}-elapsed`;
  const triggerId = `${rowId}-trigger`;
  const timeId = `${rowId}-time`;
  const state = loopRunState(run);
  const elapsed = formatElapsed(run.startedAtMs, run.endedAtMs);
  const content = (
    <>
      <span
        aria-hidden="true"
        className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/50 text-muted-foreground"
      >
        <Icon icon={LoopGlyph} size="xsm" color="inherit" />
      </span>
      <span className="min-w-0 flex-1">
        <span id={summaryId} className="block truncate type-caption font-semibold text-foreground">
          {run.summary ?? state.fallbackLine}
        </span>
        <span className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5">
          <StatePill tone={state.tone} label={state.label} />
          <LoopMetaPill>Run #{run.attemptNo}</LoopMetaPill>
          {elapsed && <LoopMetaPill icon={ClockGlyph}><span id={elapsedId}>{elapsed}</span></LoopMetaPill>}
          <LoopMetaPill><span id={triggerId}>{TRIGGER_LABEL[run.trigger]}</span></LoopMetaPill>
        </span>
      </span>
      <time
        id={timeId}
        dateTime={new Date(runMoment(run)).toISOString()}
        className="shrink-0 type-hint normal-case tracking-normal tabular-nums text-muted-foreground"
      >
        {formatClock(runMoment(run))}
      </time>
      {onOpenRun && (
        <span
          aria-hidden="true"
          className="flex shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground"
        >
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      )}
    </>
  );

  const rowClass = 'group flex w-full min-w-0 items-center gap-3 px-3.5 py-3 text-left';
  if (!onOpenRun) return <div className={rowClass}>{content}</div>;
  return (
    <button
      type="button"
      aria-label={`Open Run ${run.attemptNo}, ${state.label}`}
      aria-describedby={`${summaryId} ${triggerId} ${timeId}${elapsed ? ` ${elapsedId}` : ''}`}
      onClick={() => onOpenRun(run.id)}
      className={`${rowClass} outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`}
    >
      {content}
    </button>
  );
}
