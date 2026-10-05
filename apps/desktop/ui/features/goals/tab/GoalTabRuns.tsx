import { StatusDot } from '@astryxdesign/core/StatusDot';
import type { GoalTabRun } from '../model/goal-tab.js';
import { runRestartLabel } from '../../loops/model/run-restart-label.js';
import { relativeRunAge, runStateMeta } from './goal-tab-presentation.js';
import { GoalTabJournal } from './GoalTabJournal.js';
import { GoalTabRunList } from './GoalTabRunList.js';
import { GoalTabWorkers } from './GoalTabWorkers.js';

export function GoalTabRuns({
  runs,
  selectedRun,
  hasMore,
  loadingMore,
  onSelectRun,
  onLoadMore,
}: {
  runs: readonly GoalTabRun[];
  selectedRun: GoalTabRun | null;
  hasMore: boolean;
  loadingMore: boolean;
  onSelectRun: (runId: string) => void;
  onLoadMore: () => void;
}): React.JSX.Element {
  if (runs.length === 0) {
    return (
      <div className="mx-auto max-w-[640px] py-8 text-center">
        <p className="text-[13px] text-muted-foreground">No execution activity recorded for this Goal yet.</p>
      </div>
    );
  }

  const runDetail = selectedRun ? (
    <div className="min-w-0 space-y-4">
      <SelectedRunCard run={selectedRun} />
      <GoalTabWorkers threadId={selectedRun.threadId} />
      <GoalTabJournal runId={selectedRun.id} />
    </div>
  ) : (
    <p className="text-[12.5px] text-muted-foreground">Select a run to inspect details.</p>
  );

  if (runs.length === 1 && !hasMore) {
    return (
      <div className="mx-auto max-w-[720px] space-y-4">
        {runDetail}
      </div>
    );
  }

  return (
    <div className="mx-auto grid max-w-[840px] gap-6 md:grid-cols-[280px_1fr]">
      <GoalTabRunList
        runs={runs}
        selectedRunId={selectedRun?.id ?? null}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onSelectRun={onSelectRun}
        onLoadMore={onLoadMore}
      />
      {runDetail}
    </div>
  );
}

function SelectedRunCard({ run }: { run: GoalTabRun }): React.JSX.Element {
  const state = runStateMeta(run);
  const restartLabel = runRestartLabel(run.reseatCount);
  return (
    <div className="space-y-2.5 rounded-card border border-border/70 bg-card/60 p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <StatusDot variant={state.tone} label={state.label} />
          <span className="text-[13px] font-semibold text-foreground">Run #{run.attemptNo}</span>
          <span className="rounded-sm border border-border/60 bg-muted/40 px-1.5 py-0.5 type-micro font-medium text-muted-foreground capitalize">{state.label}</span>
          {restartLabel && <span className="type-micro font-mono text-warning">{restartLabel}</span>}
        </div>
        <span className="font-mono type-micro text-muted-foreground">{relativeRunAge(run.updatedAtMs)}</span>
      </div>
      {run.briefSnapshot && (
        <div className="rounded-sm border border-border/40 bg-muted/20 p-3 text-[12.5px] leading-relaxed text-foreground select-text">
          {run.briefSnapshot}
        </div>
      )}
    </div>
  );
}
