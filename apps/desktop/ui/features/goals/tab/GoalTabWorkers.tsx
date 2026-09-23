import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { RunGlyph } from '../../../components/icons/index.js';
import { useGoalRunWorkers } from '../runtime/useGoalRunWorkers.js';
import { workerStateMeta } from './goal-tab-presentation.js';

export function GoalTabWorkers({ threadId }: { threadId: string | null }): React.JSX.Element | null {
  const { workers, status, hasMore, loadingMore, loadMore } = useGoalRunWorkers(threadId);
  if (!threadId || (status === 'ready' && workers.length === 0)) return null;

  return (
    <section aria-label="Workers" className="space-y-2">
      <div className="flex items-center justify-between px-0.5">
        <h2 className="text-[12px] font-semibold text-foreground tracking-tight">Active Workers</h2>
        <span className="font-mono type-micro text-muted-foreground">{workers.length} {workers.length === 1 ? 'task' : 'tasks'}</span>
      </div>
      {status === 'loading' && <p className="text-[11.5px] text-muted-foreground">Loading workers...</p>}
      {status === 'error' && <p className="text-[11.5px] text-muted-foreground">Workers are unavailable right now.</p>}
      {workers.length > 0 && (
        <div className="overflow-hidden rounded-card border border-border/70 bg-card/60 shadow-sm divide-y divide-border/50">
          {workers.map((worker) => {
            const state = workerStateMeta(worker.liveness);
            return (
              <div key={worker.workerId} className="flex min-w-0 items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-accent/20">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted/60 text-muted-foreground">
                    <Icon icon={RunGlyph} size="xsm" color="inherit" />
                  </div>
                  <div className="min-w-0">
                    <span className="block truncate text-[12.5px] font-medium text-foreground">{worker.title}</span>
                    <span className="block truncate type-micro text-muted-foreground">{worker.roleName}</span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 rounded-sm border border-border/50 bg-muted/30 px-2 py-0.5 type-micro">
                  <StatusDot variant={state.tone} label="" />
                  <span className="text-muted-foreground font-medium">{state.label}</span>
                </div>
              </div>
            );
          })}
        </div>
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
