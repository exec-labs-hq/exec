import { loopState } from '../model/loop-state.js';
import { LoopPlanFact } from '../components/LoopPlanFact.js';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronLeftGlyph } from '../../../components/icons/index.js';
import type { LoopDetailPageProps } from '../model/loop-detail.js';
import { scheduleSummary } from '../model/loop-presentation.js';
import { formatDuration, formatMoment } from '../model/loop-time-formatters.js';
import { LoopDetailOverflowMenu } from '../components/LoopDetailOverflowMenu.js';
import { LoopRunsSection } from '../components/LoopRunsSection.js';
import { COLUMN } from '../components/LoopSurfaceLayout.js';
import { Fact, SECTION_LABEL, StatePill } from '../components/LoopSurfaceState.js';

/** A Loop holds the recurring definition and displays its authoritative execution log. */
export function LoopDetailPage({
  loop,
  workspaceThreads, onOpenPlan,
  busy,
  onBack,
  onEdit,
  onTogglePause,
  onDelete,
  onRun, onOpenRun, onOpenWorkspace, startStatus, startError,
}: LoopDetailPageProps): React.JSX.Element {
  const schedule = loop.schedule;
  const state = loopState(loop);

  return (
    <div className="h-full min-h-0 overflow-auto bg-background">
      <div className={`${COLUMN} flex min-h-full flex-col pb-16 pt-10`}>
        {/* Back Link */}
        <button
          type="button"
          onClick={onBack}
          className="mb-4 inline-flex items-center gap-1.5 rounded-sm text-[12px] font-medium text-muted-foreground outline-none transition-colors interactive-surface hover:text-foreground focus-visible:text-foreground"
        >
          <Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" />
          <span>Loops</span>
        </button>

        {/* Page Header */}
        <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-3">
              <h1 className="truncate text-[22px] font-semibold tracking-[-0.02em] text-foreground">
                {loop.name}
              </h1>
              <StatePill variant={state.variant} label={state.label} title={state.title} />
            </div>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {scheduleSummary(schedule)} in <span className="font-medium text-foreground/80">{loop.projectName}</span>
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button type="button" disabled={busy} onClick={onOpenWorkspace ?? onRun} className="inline-flex h-8 items-center rounded-sm bg-primary px-3 text-[12px] font-medium text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">{onOpenWorkspace ? 'Open workspace' : busy && startStatus ? 'Preparing...' : !loop.schedule && loop.completedAtMs ? 'Run again' : 'Run now'}</button>
            <button
              type="button"
              disabled={busy}
              onClick={onEdit}
              className="inline-flex h-8 shrink-0 items-center justify-center rounded-sm border border-border bg-card px-3 text-[12px] font-medium text-foreground shadow-2xs transition-colors interactive-surface hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
            >
              Edit
            </button>
            <LoopDetailOverflowMenu loop={loop} onTogglePause={onTogglePause} onDelete={onDelete} />
          </div>
        </header>

        {state.label === 'Needs you' && <p className="mb-3 text-[12px] text-muted-foreground">Open the latest Run to answer the agent or review what stopped it.{loop.latestRunId && <button type="button" onClick={() => onOpenRun?.(loop.latestRunId!)} className="interactive-surface ml-2 rounded-sm text-primary underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring">View Run</button>}</p>}
        {startStatus && <p role="status" className="mb-3 text-[12px] text-muted-foreground">{startStatus}</p>}
        {startError && <p role="alert" className="mb-3 text-[12px] text-destructive">{startError}</p>}
        {/* Goal card */}
        <section className="overflow-hidden rounded-card border border-border/70 bg-card/60 shadow-inset-hairline divide-y divide-border/60">
          <div className="bg-muted/20 px-4 py-2.5">
            <h2 className={SECTION_LABEL}>Goal</h2>
          </div>
          <div className="px-4 py-3.5">
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">
              {loop.goal}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-4 px-4 py-3.5 sm:grid-cols-5">
            <Fact label="Project">{loop.projectName}</Fact>
            <Fact label="Schedule">{scheduleSummary(schedule)}</Fact>
            <Fact label="Next due">{loop.state === 'paused' ? 'Paused' : formatMoment(loop.nextDueAtMs)}</Fact>
            <Fact label="Plan">{<LoopPlanFact loop={loop} threads={workspaceThreads} onOpenPlan={onOpenPlan} />}</Fact>
            <Fact label="Time limit">{formatDuration(loop.timeLimitSeconds)}</Fact>
          </div>
        </section>

        {/* Expandable Execution Runs Section */}
        <LoopRunsSection loopId={loop.id} onOpenRun={onOpenRun} />
      </div>
    </div>
  );
}
