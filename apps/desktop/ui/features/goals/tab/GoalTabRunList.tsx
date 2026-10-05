import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import type { GoalTabRun } from '../model/goal-tab.js';
import { runRestartLabel } from '../../loops/model/run-restart-label.js';
import { relativeRunAge, runStateMeta } from './goal-tab-presentation.js';

export function GoalTabRunList({
  runs,
  selectedRunId,
  hasMore,
  loadingMore,
  onSelectRun,
  onLoadMore,
}: {
  runs: readonly GoalTabRun[];
  selectedRunId: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onSelectRun: (runId: string) => void;
  onLoadMore: () => void;
}): React.JSX.Element {
  if (runs.length === 0) {
    return <p className="text-[12px] text-muted-foreground">No runs recorded yet.</p>;
  }
  return (
    <section aria-label="Runs" className="space-y-2">
      <div className="flex items-center justify-between px-0.5">
        <h2 className="text-[12px] font-semibold text-foreground tracking-tight">Run History</h2>
        <span className="font-mono type-micro text-muted-foreground">{runs.length} {runs.length === 1 ? 'run' : 'runs'}</span>
      </div>
      <ol className="overflow-hidden rounded-card border border-border/70 bg-card/60 shadow-sm divide-y divide-border/50">
        {runs.map((run) => (
          <GoalTabRunRow
            key={run.id}
            run={run}
            selected={run.id === selectedRunId}
            onSelect={() => onSelectRun(run.id)}
          />
        ))}
      </ol>
      {hasMore && (
        <div className="flex justify-center py-2">
          <Button
            label={loadingMore ? 'Loading older Runs' : 'Show older Runs'}
            variant="secondary"
            size="sm"
            isLoading={loadingMore}
            isDisabled={loadingMore}
            onClick={onLoadMore}
          />
        </div>
      )}
    </section>
  );
}

function GoalTabRunRow({
  run,
  selected,
  onSelect,
}: {
  run: GoalTabRun;
  selected: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  const state = runStateMeta(run);
  const restartLabel = runRestartLabel(run.reseatCount);
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={`flex w-full min-w-0 items-start gap-3 px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-accent/30 focus-visible:bg-accent/30 ${selected ? 'bg-accent/50 text-foreground' : ''}`}
      >
        <StatusDot variant={state.tone} label={state.label} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2 text-[12.5px] text-foreground">
            <span className="shrink-0 font-medium">Run {run.attemptNo}</span>
            <span className="truncate text-muted-foreground">{state.label}</span>
            {restartLabel && <span data-goal-run-restarts className="shrink-0 text-muted-foreground font-mono type-micro">{restartLabel}</span>}
          </span>
          <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">{run.briefSnapshot}</span>
        </span>
        <time
          className="shrink-0 font-mono type-micro text-muted-foreground tabular-nums"
          dateTime={new Date(run.updatedAtMs).toISOString()}
        >
          {relativeRunAge(run.updatedAtMs)}
        </time>
      </button>
    </li>
  );
}
