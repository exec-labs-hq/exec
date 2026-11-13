import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  OpenRefGlyph,
} from '../../../components/icons/index.js';
import type { LoopRun } from '../model/loop-run.js';
import { cleanRunBrief, loopRunState } from '../model/loop-state.js';
import { formatDuration, formatMoment } from '../model/loop-time-formatters.js';
import { Fact, SECTION_LABEL, StatePill } from './LoopSurfaceState.js';

const TRIGGER_LABEL: Readonly<Record<LoopRun['trigger'], string>> = {
  schedule: 'Scheduled',
  manual: 'Manual',
  chat: 'Chat',
};

export function LoopRunHistoryRow({
  run,
  onOpenRun,
}: {
  run: LoopRun;
  onOpenRun?: (id: string) => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const detailsId = `run-history-${run.id}`;
  const state = loopRunState(run);
  const brief = cleanRunBrief(run.briefSnapshot);

  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded(!expanded)}
        className="group flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors duration-(--duration-fast) interactive-surface hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span
          aria-hidden="true"
          className="flex size-6 shrink-0 items-center justify-center rounded-compact-control bg-muted/50 text-muted-foreground transition-colors duration-(--duration-fast) group-hover:bg-muted group-hover:text-foreground"
        >
          <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
        <span className="shrink-0 font-mono text-[12px] font-medium tabular-nums text-foreground">
          Run #{run.attemptNo}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted-foreground">
          {run.summary ?? state.fallbackLine}
        </span>
        <span className="hidden shrink-0 font-mono text-[11.5px] tabular-nums text-muted-foreground sm:inline">
          {formatMoment(run.startedAtMs ?? run.createdAtMs)}
        </span>
        <StatePill tone={state.tone} label={state.label} />
      </button>

      {expanded && (
        <div id={detailsId} className="space-y-3.5 border-t border-border bg-background/40 px-4 py-4">
          {run.summary && (
            <div className="rounded-sm border border-border/70 bg-card/70 px-3.5 py-2.5">
              <p className={SECTION_LABEL}>Summary</p>
              <p className="mt-1 whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground">
                {run.summary}
              </p>
            </div>
          )}
          <div className="rounded-sm border border-border/60 bg-card/40 px-3.5 py-2.5">
            <p className={SECTION_LABEL}>Goal for this Run</p>
            <p className="mt-1 whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground">
              {brief.goal}
            </p>
            {brief.note && (
              <p className="mt-2 border-t border-border/60 pt-2 text-[12px] text-muted-foreground">
                <span className="font-medium text-foreground/85">Context added: </span>
                {brief.note}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-end justify-between gap-4 pt-0.5">
            <div className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
              <Fact label="Trigger">{TRIGGER_LABEL[run.trigger]}</Fact>
              <Fact label="Started">{formatMoment(run.startedAtMs)}</Fact>
              <Fact label="Ended">{formatMoment(run.endedAtMs)}</Fact>
              <Fact label="Time limit">{formatDuration(run.maxRunSeconds)}</Fact>
            </div>
            {onOpenRun && (
              <Button
                label="Open Run"
                variant="secondary"
                size="sm"
                icon={<Icon icon={OpenRefGlyph} size="xsm" color="inherit" />}
                onClick={() => onOpenRun(run.id)}
              />
            )}
          </div>
        </div>
      )}
    </li>
  );
}
