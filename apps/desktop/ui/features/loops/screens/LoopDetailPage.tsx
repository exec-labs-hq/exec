import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronLeftGlyph } from '../../../components/icons/index.js';
import type { LoopDetailPageProps } from '../model/loop-detail.js';
import { scheduleSummary } from '../model/loop-presentation.js';
import { formatDuration, formatMoment } from '../model/loop-time-formatters.js';
import { LoopDetailOverflowMenu } from '../components/LoopDetailOverflowMenu.js';
import { Fact, SECTION_LABEL, StatePill } from '../components/LoopSurfaceState.js';

/** A Loop holds the recurring definition. The Goal board holds its executions. */
export function LoopDetailPage({
  loop,
  busy,
  onBack,
  onEdit,
  onTogglePause,
  onDelete,
  onOpenBoard,
}: LoopDetailPageProps): React.JSX.Element {
  const schedule = loop.schedule;
  const state = loop.state === 'paused'
    ? { variant: 'neutral' as const, label: 'Paused' }
    : { variant: 'success' as const, label: 'Active' };

  return (
    <div className="h-full min-h-0 overflow-auto bg-background">
      <div className="mx-auto flex min-h-full w-full max-w-[680px] flex-col px-6 pb-12 pt-7">
        <header className="mb-4">
          <button
            type="button"
            className="flex items-center gap-1 rounded-sm text-[11px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
            onClick={onBack}
          >
            <Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" />
            Loops
          </button>
          <div className="mt-2 flex min-w-0 items-center gap-2.5">
            <h1 className="truncate text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
              {loop.name}
            </h1>
            <StatePill variant={state.variant} label={state.label} />
          </div>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            {scheduleSummary(schedule)} in {loop.projectName}
          </p>
        </header>

        <div className="mb-4 flex items-center gap-2">
          <Button label="Edit schedule" variant="primary" size="sm" isDisabled={busy} onClick={onEdit} />
          <Button label="View Goal board" variant="secondary" size="sm" onClick={onOpenBoard} />
          <LoopDetailOverflowMenu loop={loop} onTogglePause={onTogglePause} onDelete={onDelete} />
        </div>

        <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
          <p className={SECTION_LABEL}>Definition</p>
          <p className="mt-1.5 whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground">
            {loop.objective}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-3 border-t border-border pt-3 sm:grid-cols-4">
            <Fact label="Project">{loop.projectName}</Fact>
            <Fact label="Schedule">{scheduleSummary(schedule)}</Fact>
            <Fact label="Next due">{loop.state === 'paused' ? 'Paused' : formatMoment(loop.nextDueAtMs)}</Fact>
            <Fact label="Time limit">{formatDuration(loop.maxRunSeconds)}</Fact>
          </div>
        </section>
        <p className="mt-3 text-[11.5px] text-muted-foreground">
          Execution history and current work are on the Goal board.
        </p>
      </div>
    </div>
  );
}
