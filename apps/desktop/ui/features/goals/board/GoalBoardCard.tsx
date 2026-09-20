import { Icon } from '@astryxdesign/core/Icon';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { RepoGlyph } from '../../../components/icons/index.js';
import type { DisplayGoalBoardItem, GoalBoardRun } from '../model/goal-board.js';
import { runRestartLabel } from '../model/run-restart-label.js';
import { goalLiveLine, goalOriginLabel, relativeGoalAge } from './model/goal-card-presentation.js';
import { PlanPriorityGlyph } from './PlanBoardGlyphs.js';

function isTeamCard(item: DisplayGoalBoardItem): item is Extract<DisplayGoalBoardItem, { isLocal: false }> {
  return item.isLocal === false;
}

export function GoalBoardCard({
  item,
  laneTitle,
  onOpen,
  onContinueRun,
  onReview,
  onOpenPlan,
}: {
  item: DisplayGoalBoardItem;
  laneTitle: string;
  onOpen?: () => void;
  onContinueRun?: (run: GoalBoardRun) => void;
  onReview?: () => void;
  onOpenPlan?: (planId: string) => void;
}): React.JSX.Element {
  const live = goalLiveLine(item);
  const run = item.latestRun;
  const teamCard = isTeamCard(item);
  const localRun: GoalBoardRun | null = teamCard ? null : item.latestRun;
  const origin = goalOriginLabel(item);
  const age = relativeGoalAge(item.goal.updatedAtMs);
  const summary = teamCard ? item.latestRun?.progressSummary ?? null : localRun?.briefSnapshot || item.goal.objective;
  const restartLabel = localRun ? runRestartLabel(localRun.reseatCount) : null;
  const ariaLabel = [
    `${onOpen ? 'Open goal' : 'Goal'} ${item.goal.title}`,
    laneTitle,
    live && run ? `${live.primary}, run ${run.attemptNo}` : null,
    item.goal.key,
  ].filter(Boolean).join(', ');

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-goal-card={item.goal.id}
      className="group relative rounded-card border border-border/50 bg-card p-4 transition-[border-color,background-color] duration-(--duration-fast) hover:border-border hover:bg-accent/40"
    >
      {onOpen && <button
        type="button"
        aria-label={ariaLabel}
        onClick={onOpen}
        className="absolute inset-0 z-0 cursor-pointer rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 active:bg-accent"
      />}
      <div className="pointer-events-none relative z-10 flex flex-col gap-2.5">
        <h3 className="min-w-0 text-[13px] font-medium leading-[1.35] text-foreground line-clamp-2">
          {item.goal.title}
        </h3>
        {summary && <p data-goal-summary={teamCard ? undefined : true} data-goal-progress={teamCard ? true : undefined} className="truncate text-[12.5px] leading-(--type-caption-line-height) text-muted-foreground">{summary}</p>}
        {teamCard && item.plan && (
          <a
            data-goal-plan-link
            href={`#archived-plan:${item.plan.id}`}
            onClick={(event) => {
              event.preventDefault();
              onOpenPlan?.(item.plan!.id);
            }}
            className="pointer-events-auto w-fit max-w-full truncate text-[12px] text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            {item.plan.title}
          </a>
        )}
        {item.repository && (
          <div className="flex min-w-0 items-center gap-2 type-micro text-muted-foreground">
            <Icon icon={RepoGlyph} size="xsm" color="inherit" />
            <span className="min-w-0 flex-1 truncate" title={item.repository.name}>{item.repository.name}</span>
            {item.repository.branch && <span className="max-w-1/2 truncate font-mono" title={item.repository.branch}>{item.repository.branch}</span>}
          </div>
        )}
        {live && run && (
          <div data-goal-live-line className="-mb-2.5 flex h-5 min-w-0 items-center gap-1.5 type-micro text-muted-foreground">
            <div aria-hidden="true" className="flex min-w-0 flex-1 items-center gap-1.5">
              <StatusDot variant={live.tone} label="" />
              <span className="min-w-0 flex-1 truncate">{live.primary}</span>
              {live.secondary && <span className="shrink-0">{live.secondary}</span>}
              <span className="shrink-0 font-mono">run {run.attemptNo}</span>
              {restartLabel && <span data-goal-run-restarts className="shrink-0">{restartLabel}</span>}
            </div>
            {live.action === 'continue' && onContinueRun && localRun && (
              <button
                type="button"
                aria-label={`Continue ${item.goal.key}`}
                onClick={() => onContinueRun(localRun)}
                className="pointer-events-auto h-5 shrink-0 rounded-sm bg-primary px-1.5 text-[11px] leading-none text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                Continue
              </button>
            )}
            {live.action === 'review' && onReview && (
              <button
                type="button"
                aria-label={`Review ${item.goal.key}`}
                onClick={onReview}
                className="pointer-events-auto h-5 shrink-0 rounded-sm border border-border px-1.5 text-[11px] leading-none text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                Review
              </button>
            )}
          </div>
        )}
        <div className="flex items-center gap-2 border-t border-border/50 pt-2 type-micro text-muted-foreground">
          <span aria-label={`Priority: ${item.goal.priority}`} className="flex size-5 shrink-0 items-center justify-center"><PlanPriorityGlyph priority={item.goal.priority} size="sm" /></span>
          <span className="shrink-0 font-mono text-kanban-micro-foreground">{item.goal.key}</span>
          <span data-goal-origin className="rounded-sm border border-border/50 px-1.5 py-0.5 text-foreground">{origin}</span>
          {teamCard && <span data-goal-owner className="min-w-0 truncate">{item.ownerDisplayName}</span>}
          <span title={`Updated ${age}`} className="ml-auto shrink-0 tabular-nums"><span className="sr-only">Updated </span>{age}</span>
        </div>
      </div>
    </div>
  );
}
