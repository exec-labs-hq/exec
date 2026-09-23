import { useEffect, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';
import { goalTabGet } from '../../goals/api/goal-tab.js';
import type { GoalTabRun } from '../../goals/model/goal-tab.js';
import { runRestartLabel } from '../../goals/model/run-restart-label.js';
import { SidebarStatusIcon, type WorktreeStatus } from '../../navigation/sidebar/SidebarStatusIcon.js';
import { formatMoment } from '../model/loop-time-formatters.js';

function deriveRunStatus(run: GoalTabRun): WorktreeStatus {
  if (
    run.phase === 'needs_human' ||
    run.phase === 'review' ||
    run.outcome === 'failed' ||
    run.outcome === 'time_limit_exceeded'
  ) {
    return { state: 'attention', label: 'Needs attention' };
  }
  if (run.phase === 'running' || run.phase === 'preparing' || run.phase === 'planning') {
    return { state: 'working', label: 'Working' };
  }
  if (run.outcome === 'stopped') {
    return { state: 'parked', label: 'Stopped' };
  }
  if (run.phase === 'settled' && run.outcome === 'succeeded') {
    return { state: 'ready', label: 'Completed' };
  }
  return { state: 'queued', label: 'Scheduled' };
}

function runDurationLabel(startedAtMs: number | null, endedAtMs: number | null): string | null {
  if (!startedAtMs) return null;
  const end = endedAtMs ?? Date.now();
  const seconds = Math.max(1, Math.round((end - startedAtMs) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes}m ${remainingSeconds}s`;
}

/** Expandable schedule runs matching the Settings worker role aesthetic. */
export function LoopRunsSection({ goalId }: { goalId: string }): React.JSX.Element {
  const [runs, setRuns] = useState<GoalTabRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    goalTabGet(goalId)
      .then((detail) => {
        if (active) {
          setRuns(detail.runs.items);
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [goalId]);

  if (loading && runs.length === 0) {
    return (
      <div className="mt-6 rounded-card border border-border bg-card/60 p-4 text-center text-[12px] text-muted-foreground">
        Loading run history...
      </div>
    );
  }

  return (
    <section className="mt-6">
      <div className="mb-2 flex items-baseline justify-between px-1">
        <h2 className="text-[11.5px] font-medium text-muted-foreground">
          Run history ({runs.length})
        </h2>
        <span className="text-[11px] text-muted-foreground">Authoritative execution log</span>
      </div>

      <div className="overflow-hidden rounded-card border border-border/70 bg-card/60 shadow-inset-hairline divide-y divide-border/60">
        {runs.length === 0 ? (
          <div className="px-4 py-8 text-center text-[12.5px] text-muted-foreground">
            No runs recorded yet for this schedule.
          </div>
        ) : (
          runs.map((run) => {
            const isExpanded = expandedRunId === run.id;
            const status = deriveRunStatus(run);
            const duration = runDurationLabel(run.startedAtMs, run.endedAtMs);
            const restart = runRestartLabel(run.reseatCount);

            return (
              <div key={run.id}>
                <button
                  type="button"
                  onClick={() => setExpandedRunId(isExpanded ? null : run.id)}
                  aria-expanded={isExpanded}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60"
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted/60 text-muted-foreground transition-colors">
                    <Icon icon={isExpanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
                  </span>

                  <div className="flex shrink-0 items-center">
                    <SidebarStatusIcon status={status} />
                  </div>

                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-[13px] font-medium text-foreground">
                        Run #{run.attemptNo}
                      </span>
                      <span className="rounded-sm bg-muted/70 px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground capitalize">
                        {run.phase.replace('_', ' ')}
                      </span>
                      {run.outcome && (
                        <span className="text-[11px] font-medium text-muted-foreground capitalize">
                          ({run.outcome.replace('_', ' ')})
                        </span>
                      )}
                    </span>
                    {run.briefSnapshot && (
                      <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">
                        {run.briefSnapshot}
                      </span>
                    )}
                  </span>

                  <div className="flex shrink-0 items-center gap-3 font-mono text-[11.5px] text-muted-foreground">
                    {duration && <span>{duration}</span>}
                    {run.startedAtMs && <span>{formatMoment(run.startedAtMs)}</span>}
                  </div>
                </button>

                {isExpanded && (
                  <div className="border-t border-border/60 bg-muted/15 px-4 py-3.5">
                    <div className="flex flex-col gap-2.5 text-[12px]">
                      <div>
                        <span className="text-[11px] font-medium text-muted-foreground">
                          Summary
                        </span>
                        <p className="mt-1 text-foreground leading-relaxed">
                          {run.briefSnapshot || 'No brief summary available.'}
                        </p>
                      </div>

                      <div className="grid grid-cols-2 gap-3 pt-2 text-[11.5px] sm:grid-cols-4">
                        <div>
                          <span className="text-muted-foreground">Trigger</span>
                          <p className="font-medium text-foreground capitalize">{run.trigger}</p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Restarts</span>
                          <p className="font-medium text-foreground">{restart || 'None'}</p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Started</span>
                          <p className="font-mono text-foreground">{formatMoment(run.startedAtMs)}</p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Ended</span>
                          <p className="font-mono text-foreground">{formatMoment(run.endedAtMs)}</p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
