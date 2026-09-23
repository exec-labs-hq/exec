import { Icon } from '@astryxdesign/core/Icon';
import { SideNav } from '@astryxdesign/core/SideNav';
import { useEffect, useState } from 'react';
import { RepoGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import { SidebarStatusIcon } from '../../navigation/sidebar/SidebarStatusIcon.js';
import type { DisplayGoalBoardItem, GoalBoardRun } from '../model/goal-board.js';
import { formatHarnessName } from '../model/harness-name.js';
import { runRestartLabel } from '../model/run-restart-label.js';
import {
  deriveGoalStatus,
  goalLiveLine,
  goalOriginBadgeText,
  relativeGoalAge,
} from './model/goal-card-presentation.js';
import { GoalInspectorWorkers, WorkerLivenessBadge } from './components/GoalInspectorWorkers.js';

export interface GoalBoardInspectorProps {
  item: DisplayGoalBoardItem;
  onClose: () => void;
  onOpenInWorkspace: () => void;
  onContinueRun?: (run: GoalBoardRun) => void;
}

/**
 * Sleek, modern SideNav Goal Inspector docked seamlessly alongside the Kanban board.
 */
export function GoalBoardInspector({
  item,
  onClose,
  onOpenInWorkspace,
  onContinueRun,
}: GoalBoardInspectorProps): React.JSX.Element {
  const live = goalLiveLine(item);
  const run = item.latestRun;
  const goalStatus = deriveGoalStatus(item);
  const isLocal = item.isLocal !== false;
  const localRun: GoalBoardRun | null = isLocal ? item.latestRun : null;
  const origin = goalOriginBadgeText(item);
  const age = relativeGoalAge(item.goal.updatedAtMs);
  const restartLabel = localRun ? runRestartLabel(localRun.reseatCount) : null;
  const laneTitle = item.lane === 'scheduled' ? 'Scheduled' : item.lane === 'running' ? 'Running' : item.lane === 'needs_you' ? 'Needs you' : 'Completed';
  const harnessId = item.harnessId ?? (isLocal ? 'codex' : null);
  const harnessName = harnessId ? formatHarnessName(harnessId) : 'Agent';
  const [delegatedWorkerCount, setDelegatedWorkerCount] = useState<number>(0);
  const hasDelegation = delegatedWorkerCount > 0;

  let leadLiveness = 'stopped';
  if (localRun) {
    if (localRun.phase === 'running') leadLiveness = 'working';
    else if (localRun.phase === 'needs_human' || localRun.phase === 'review') leadLiveness = 'review';
    else if (localRun.phase === 'settled') leadLiveness = localRun.outcome === 'succeeded' ? 'done' : 'stopped';
  } else if (item.lane === 'running') {
    leadLiveness = 'working';
  } else if (item.lane === 'needs_you') {
    leadLiveness = 'review';
  } else if (item.lane === 'done') {
    leadLiveness = 'done';
  }

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <aside
      role="dialog"
      aria-label={`Goal details for ${item.goal.title}`}
      className="inspector-slide-in relative flex h-full shrink-0 border-l border-border bg-background shadow-panel"
    >
      <SideNav
        className="flex h-full w-[400px] flex-col bg-background"
        header={
          <div className="flex w-full items-center justify-between gap-2 border-b border-border/60 bg-background px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              {harnessId && <HarnessIcon harnessId={harnessId} label={harnessName} size="sm" />}
              <span className="truncate type-caption font-medium text-foreground">{harnessName}</span>
              <span className="rounded-sm border border-border/70 bg-muted/40 px-2 py-0.5 type-micro font-medium text-muted-foreground capitalize">
                {origin}
              </span>
              <span className="rounded-sm bg-muted/60 px-2 py-0.5 type-micro font-medium text-foreground">
                {laneTitle}
              </span>
              <span className="sr-only">{item.goal.key}</span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inspector"
              className="flex size-7 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              ✕
            </button>
          </div>
        }
        topContent={
          <div className="flex flex-col gap-3 px-4 pt-2">
            <div>
              <h2 className="text-[16px] font-semibold leading-snug text-foreground tracking-tight">
                {item.goal.title}
              </h2>
              <p className="mt-1 type-micro text-muted-foreground">Updated {age}</p>
            </div>
            {live && (
              <div className="flex items-center justify-between rounded-card border border-border/60 bg-muted/30 p-3">
                <div className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-foreground">{live.primary}</span>
                  {live.secondary && <span className="mt-0.5 block type-micro text-muted-foreground">{live.secondary}</span>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {run && (
                    <span className="rounded-sm border border-border/50 bg-card px-2 py-0.5 font-mono type-micro text-muted-foreground">
                      Run #{run.attemptNo}
                    </span>
                  )}
                  {restartLabel && (
                    <span className="rounded-sm bg-warning/10 px-2 py-0.5 type-micro font-medium text-warning">
                      {restartLabel}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        }
        footer={
          <div className="flex w-full items-center justify-end border-t border-border/60 bg-background px-4 py-3">
            <button
              type="button"
              onClick={onOpenInWorkspace}
              className="inline-flex h-8 items-center justify-center rounded-sm border border-border bg-card px-4 text-[12px] font-medium text-foreground shadow-2xs transition-colors hover:bg-muted hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent/40"
            >
              Open in Workspace →
            </button>
          </div>
        }
      >
        <div className="space-y-3.5 px-4 py-2">
          {/* Lead Agent / Assigned Agent Section */}
          {harnessId && (
            <div className="space-y-2" data-goal-inspector-agent>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {hasDelegation ? 'Lead agent' : 'Assigned agent'}
                </span>
                {hasDelegation && (
                  <span className="rounded-full bg-muted/60 px-2 py-0.5 type-micro font-medium text-muted-foreground">
                    Orchestrator
                  </span>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 rounded-card border border-border/50 bg-muted/20 px-3 py-2.5 transition-colors hover:border-border-strong hover:bg-muted/30">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex size-7 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-card shadow-2xs">
                    <HarnessIcon harnessId={harnessId} label={harnessName} size="sm" />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col justify-center">
                    <span className="truncate text-[12.5px] font-medium text-foreground leading-tight" title={harnessName}>
                      {harnessName}
                    </span>
                    <span className="truncate type-micro text-muted-foreground leading-tight">
                      {hasDelegation ? 'Lead orchestrator' : 'Coding agent harness'}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center justify-center">
                  <WorkerLivenessBadge liveness={leadLiveness} />
                </div>
              </div>
            </div>
          )}

          {/* Delegated Workers */}
          <GoalInspectorWorkers item={item} onWorkersChange={setDelegatedWorkerCount} />

          {/* Full Objective */}
          {item.goal.objective && (
            <div>
              <h3 className="text-[11px] font-medium text-muted-foreground">Objective</h3>
              <div className="mt-1.5 rounded-card border border-border/50 bg-muted/20 p-3 select-text">
                <p className="text-[12.5px] leading-relaxed text-foreground whitespace-pre-wrap">
                  {item.goal.objective}
                </p>
              </div>
            </div>
          )}

          {/* Repository & Branch */}
          {item.repository && (
            <div className="flex items-center">
              <div className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-sm border border-border/60 bg-muted/30 px-2.5 py-1.5 text-[12px] text-foreground leading-none">
                <span className="flex shrink-0 items-center text-muted-foreground">
                  <Icon icon={RepoGlyph} size="xsm" color="inherit" />
                </span>
                <span className="truncate font-medium text-foreground leading-none" title={item.repository.name}>
                  {item.repository.name}
                </span>
                {item.repository.branch && (
                  <>
                    <span className="shrink-0 text-muted-foreground/40 font-normal leading-none">/</span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground/80 leading-none" title={item.repository.branch}>
                      {item.repository.branch}
                    </span>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Status & Schedule Info */}
          <div className="grid grid-cols-2 gap-2 text-[12px]">
            <div className="rounded-card border border-border/50 bg-muted/20 p-2.5">
              <span className="block text-[11px] font-medium text-muted-foreground">Status</span>
              <div className="mt-1 flex items-center gap-1.5">
                <SidebarStatusIcon status={goalStatus} />
                <span className="font-medium text-foreground">{goalStatus.label}</span>
              </div>
            </div>
            <div className="rounded-card border border-border/50 bg-muted/20 p-2.5">
              <span className="block text-[11px] font-medium text-muted-foreground">Schedule</span>
              <span className="mt-1 block truncate font-medium text-foreground">{item.schedule?.cadenceLabel ?? 'On-demand'}</span>
            </div>
          </div>
        </div>
      </SideNav>
    </aside>
  );
}
