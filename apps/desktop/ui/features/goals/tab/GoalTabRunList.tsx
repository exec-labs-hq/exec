import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import type { GoalTabRun } from '../model/goal-tab.js';
import { runRestartLabel } from '../model/run-restart-label.js';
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
    return <p className="px-3 py-5 text-[12.5px] text-muted-foreground">No Runs yet.</p>;
  }
  return (
    <section aria-label="Runs">
      <ol className="border-y border-border">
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
        <div className="flex justify-center py-3">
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
    <li className="border-b border-border last:border-b-0">
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={`flex w-full min-w-0 items-start gap-3 px-3 py-2 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted ${selected ? 'bg-accent/60' : ''}`}
      >
        <StatusDot variant={state.tone} label={state.label} />
        <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2 text-[12.5px] text-foreground">
              <span className="shrink-0 font-medium">Run {run.attemptNo}</span>
              <span className="truncate text-muted-foreground">{state.label}</span>
              {restartLabel && <span data-goal-run-restarts className="shrink-0 text-muted-foreground">{restartLabel}</span>}
          </span>
          <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">{run.briefSnapshot}</span>
        </span>
        <time
          className="shrink-0 text-[11.5px] tabular-nums text-muted-foreground"
          dateTime={new Date(run.updatedAtMs).toISOString()}
        >
          {relativeRunAge(run.updatedAtMs)}
        </time>
      </button>
    </li>
  );
}
