import { Icon } from '@astryxdesign/core/Icon';
import { RepoGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import { SidebarStatusIcon, type WorktreeStatus } from '../../navigation/sidebar/SidebarStatusIcon.js';
import type { DisplayGoalBoardItem, GoalBoardRun } from '../model/goal-board.js';
import { formatHarnessName } from '../model/harness-name.js';
import { runRestartLabel } from '../model/run-restart-label.js';
import { useOptionalOrchestration } from '../../orchestration/public.js';
import { deriveGoalStatus, goalLiveLine, goalOriginLabel } from './model/goal-card-presentation.js';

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
  const summary = teamCard ? item.latestRun?.progressSummary ?? null : localRun?.briefSnapshot || item.goal.objective;
  const restartLabel = localRun ? runRestartLabel(localRun.reseatCount) : null;
  const harnessId = item.harnessId ?? (teamCard ? null : 'codex');
  const harnessName = harnessId ? formatHarnessName(harnessId) : 'Agent';
  const hasAction = (live?.action === 'continue' && onContinueRun && localRun) || (live?.action === 'review' && onReview);
  const goalStatus = deriveGoalStatus(item);

  const orchestration = useOptionalOrchestration();
  const threadId = localRun?.threadId;
  const activeRun = threadId && orchestration?.runsByThread ? orchestration.runsByThread.get(threadId) : null;
  const activeWorkers = activeRun?.workers.filter((w) => w.role === 'worker' || w.parentWorkerId !== null) ?? [];
  const threadAgents = (threadId && orchestration?.agentsByThread ? orchestration.agentsByThread.get(threadId) : null) ?? [];

  const localWorkers = teamCard ? null : item.localWorkers;
  const hasDelegation = activeWorkers.length > 0 || Boolean(localWorkers && (localWorkers.working > 1 || localWorkers.queued > 0));

  const candidateHarnesses: string[] = [];
  if (activeWorkers.length > 0) {
    candidateHarnesses.push(...activeWorkers.map((w) => w.harnessId));
  } else if (threadAgents.length > 1) {
    candidateHarnesses.push(...threadAgents);
  } else if (hasDelegation && harnessId) {
    candidateHarnesses.push(harnessId);
  }
  const workerHarnessCluster = [...new Set(candidateHarnesses)].slice(0, 4);
  const workerCount = (localWorkers && localWorkers.working > 0 ? localWorkers.working : activeWorkers.length) || 1;

  const ariaLabel = [
    `${onOpen ? 'Open goal' : 'Goal'} ${item.goal.title}`,
    laneTitle,
    live && run ? `${live.primary}, run ${run.attemptNo}` : null,
  ].filter(Boolean).join(', ');

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      data-goal-card={item.goal.id}
      className="group relative flex h-[158px] min-h-[158px] max-h-[158px] w-full flex-col justify-between overflow-hidden rounded-card border border-border/70 bg-card p-3.5 transition-all duration-150 hover:border-border-strong hover:bg-card/80 hover:shadow-xs"
    >
      {onOpen && (
        <button
          type="button"
          aria-label={ariaLabel}
          onClick={onOpen}
          className="absolute inset-0 z-0 cursor-pointer rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 active:bg-accent/20"
        />
      )}
      <div className="pointer-events-none relative z-10 flex h-full flex-col justify-between">
        {/* Top Section: Header, Title, Summary */}
        <div className="flex flex-col gap-1.5">
          {/* Top Header Row: Agent Icon + Name | Origin Badge */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {harnessId && (
                <span title={harnessName} className="flex shrink-0 items-center">
                  <HarnessIcon harnessId={harnessId} label={harnessName} size="md" />
                </span>
              )}
              <span className="truncate text-[12.5px] font-medium text-foreground">{harnessName}</span>
            </div>
            <span
              data-goal-origin
              className="shrink-0 rounded-sm border border-border/70 bg-muted/40 px-2 py-0.5 type-micro font-medium text-muted-foreground capitalize"
            >
              {origin}
            </span>
          </div>

          {/* Goal Title */}
          <h3 className="min-w-0 truncate text-[13.5px] font-semibold leading-snug text-foreground" title={item.goal.title}>
            {item.goal.title}
          </h3>

          {/* Summary / Progress line */}
          <p
            data-goal-summary={teamCard ? undefined : true}
            data-goal-progress={teamCard ? true : undefined}
            className={!summary ? 'invisible select-none text-[12px] leading-relaxed truncate' : 'text-[12px] leading-relaxed text-muted-foreground truncate'}
          >
            {summary || '\u00A0'}
          </p>

          {/* Team Plan Link */}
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
        </div>

        {/* Bottom Section: Live status & Footer */}
        <div className="flex flex-col gap-2">
          {/* Live Status Section */}
          {live && (
            <div
              data-goal-live-line
              className="flex items-center justify-between gap-2 text-[11.5px]"
            >
              <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                {hasDelegation && workerCount >= 2 && workerHarnessCluster.length > 0 && (
                  <div
                    data-goal-worker-cluster
                    className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border/60 bg-muted/40 px-1 py-0.5"
                    title={`${workerCount} active workers`}
                  >
                    <div className="flex items-center gap-1">
                      {workerHarnessCluster.map((hid, idx) => (
                        <div
                          key={`${hid}-${idx}`}
                          className="flex size-3.5 shrink-0 items-center justify-center"
                        >
                          <HarnessIcon harnessId={hid} label={formatHarnessName(hid)} size="sm" />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {live.primary !== 'Running' && (
                  <span className={`truncate font-medium ${hasAction ? 'text-warning' : 'text-foreground'}`}>
                    {live.primary}
                  </span>
                )}
                {live.secondary && (
                  <span className="truncate text-muted-foreground">
                    {live.secondary}
                  </span>
                )}
                {restartLabel && (
                  <span data-goal-run-restarts className={`shrink-0 text-[11px] ${hasAction ? 'text-muted-foreground/80' : 'text-warning'}`}>
                    {restartLabel}
                  </span>
                )}
                {run && <span className="sr-only">run {run.attemptNo}</span>}
              </div>

              {/* Hover Action Overlay for cards needing intervention */}
              {hasAction && (
                <div
                  className="absolute inset-x-0 bottom-0 z-20 flex flex-col gap-1.5 rounded-b-card rounded-t-none border-t border-border/80 bg-card p-3 shadow-floating transition-all duration-200 ease-out translate-y-3 opacity-0 pointer-events-none group-hover:translate-y-0 group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:translate-y-0 group-focus-within:opacity-100 group-focus-within:pointer-events-auto"
                >
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="truncate font-medium text-warning">
                      {live.primary}
                    </span>
                    {restartLabel && (
                      <span className="shrink-0 text-[11px] text-muted-foreground/80 font-normal">
                        {restartLabel}
                      </span>
                    )}
                  </div>
                  {live.action === 'continue' && onContinueRun && localRun && (
                    <button
                      type="button"
                      aria-label={`Unblock ${item.goal.title}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onContinueRun(localRun);
                      }}
                      className="pointer-events-auto flex h-7 w-full cursor-pointer items-center justify-center rounded-sm bg-primary px-3 text-[11.5px] font-medium text-primary-foreground shadow-2xs transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99]"
                    >
                      Unblock
                    </button>
                  )}
                  {live.action === 'review' && onReview && (
                    <button
                      type="button"
                      aria-label={`Review ${item.goal.title}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onReview();
                      }}
                      className="pointer-events-auto flex h-7 w-full cursor-pointer items-center justify-center rounded-sm border border-border bg-card px-3 text-[11.5px] font-medium text-foreground shadow-2xs transition-colors hover:bg-muted hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent/40"
                    >
                      Review
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Footer Row: Repo on left, Status on right */}
          <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2 text-[11px] text-muted-foreground">
            {item.repository ? (
              <div className="flex min-w-0 items-center leading-none">
                <div className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-sm border border-border/60 bg-muted/30 px-2 py-0.5 text-[11px] text-foreground leading-none">
                  <span className="flex size-3 shrink-0 items-center justify-center text-muted-foreground">
                    <Icon icon={RepoGlyph} size="xsm" color="inherit" />
                  </span>
                  <span className="truncate font-medium text-foreground leading-none" title={item.repository.name}>
                    {item.repository.name}
                  </span>
                  {item.repository.branch && (
                    <>
                      <span className="shrink-0 text-muted-foreground/40 font-normal leading-none select-none">/</span>
                      <span className="truncate font-mono text-[10.5px] text-muted-foreground/80 leading-none" title={item.repository.branch}>
                        {item.repository.branch}
                      </span>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div />
            )}
            <div className="flex shrink-0 items-center gap-2">
              {teamCard && <span data-goal-owner className="min-w-0 truncate leading-none">{item.ownerDisplayName}</span>}
              <span className="sr-only" aria-label={`Priority: ${item.goal.priority}`} />
              <div data-goal-status className="flex shrink-0 items-center">
                <SidebarStatusIcon status={goalStatus} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
