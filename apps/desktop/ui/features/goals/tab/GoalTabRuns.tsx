import type { GoalTabRun } from '../model/goal-tab.js';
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
  return (
    <div className="grid min-h-0 gap-5 lg:grid-cols-2">
      <GoalTabRunList
        runs={runs}
        selectedRunId={selectedRun?.id ?? null}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onSelectRun={onSelectRun}
        onLoadMore={onLoadMore}
      />
      <div className="min-w-0 space-y-5">
        {selectedRun ? (
          <>
            <GoalTabJournal runId={selectedRun.id} />
            <GoalTabWorkers threadId={selectedRun.threadId} />
          </>
        ) : (
          <p className="text-[12.5px] text-muted-foreground">Select a Run to inspect its history.</p>
        )}
      </div>
    </div>
  );
}
