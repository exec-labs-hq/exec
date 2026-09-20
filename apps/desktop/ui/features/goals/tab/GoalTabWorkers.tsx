import { Button } from '@astryxdesign/core/Button';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { useGoalRunWorkers } from '../runtime/useGoalRunWorkers.js';
import { workerStateMeta } from './goal-tab-presentation.js';

export function GoalTabWorkers({ threadId }: { threadId: string | null }): React.JSX.Element | null {
  const { workers, status, hasMore, loadingMore, loadMore } = useGoalRunWorkers(threadId);
  if (!threadId) return null;
  return (
    <section aria-label="Workers" className="border-t border-border pt-3">
      <h2 className="text-[12.5px] font-medium text-foreground">Workers</h2>
      {status === 'loading' && <p className="mt-2 text-[11.5px] text-muted-foreground">Loading workers.</p>}
      {status === 'error' && <p className="mt-2 text-[11.5px] text-muted-foreground">Workers are unavailable right now.</p>}
      {status === 'ready' && workers.length === 0 && <p className="mt-2 text-[11.5px] text-muted-foreground">No workers yet.</p>}
      {workers.length > 0 && (
        <ul className="mt-2 border-y border-border">
          {workers.map((worker) => {
            const state = workerStateMeta(worker.liveness);
            return (
              <li key={worker.workerId} className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2 last:border-b-0">
                <StatusDot variant={state.tone} label={state.label} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] text-foreground">{worker.title}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">{worker.roleName}</span>
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{state.label}</span>
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && (
        <div className="mt-2 flex justify-center">
          <Button
            label={loadingMore ? 'Loading workers' : 'Show more workers'}
            variant="secondary"
            size="sm"
            isLoading={loadingMore}
            isDisabled={loadingMore}
            onClick={() => void loadMore()}
          />
        </div>
      )}
    </section>
  );
}
