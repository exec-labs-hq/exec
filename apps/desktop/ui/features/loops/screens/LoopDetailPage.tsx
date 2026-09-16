import { LoopDetailHeader } from '../components/LoopDetailHeader.js';
import { LoopDetailOverview } from '../components/LoopDetailOverview.js';
import { LoopDetailRunsTab } from '../components/LoopDetailRunsTab.js';
import { useLoopRuns } from '../hooks/useLoopRuns.js';
import type { LoopDetailPageProps } from '../model/loop-detail.js';

/** Route-driven, action-free Loop detail composition. */
export function LoopDetailPage(props: LoopDetailPageProps): React.JSX.Element {
  const { loop, tab } = props;
  const { runs, status, hasMore, loadingMore, loadMore } = useLoopRuns(loop.id);
  return (
    <div className="h-full min-h-0 overflow-auto bg-background">
      <div className="flex min-h-full flex-col pb-12 pt-7">
        <div className="mx-auto w-full max-w-[680px] px-6">
          <LoopDetailHeader
            loop={loop}
            tab={tab}
            busy={props.busy}
            runCount={runs.length}
            onBack={props.onBack}
            onSelectTab={props.onSelectTab}
            onRunNow={props.onRunNow}
            onEdit={props.onEdit}
            onTogglePause={props.onTogglePause}
            onDelete={props.onDelete}
          />
          {status === 'error' ? (
            <LoopRunsLoadError />
          ) : status === 'loading' ? (
            <div className="rounded-card border border-border bg-card/40 px-4 py-10 text-center">
              <p className="text-[11.5px] text-muted-foreground">Loading Runs…</p>
            </div>
          ) : tab === 'overview' ? (
            <LoopDetailOverview
              loop={loop}
              runs={runs}
              busy={props.busy}
              onRunNow={props.onRunNow}
              onOpenRun={props.onOpenRun}
              onOpenReport={props.onOpenReport}
              onStopRun={props.onStopRun}
              onRetryRun={props.onRetryRun}
              onRetrySync={props.onRetrySync}
              onAcknowledgeRun={props.onAcknowledgeRun}
              onViewAll={() => props.onSelectTab('runs')}
            />
          ) : (
            <LoopDetailRunsTab
              loop={loop}
              runs={runs}
              hasMore={hasMore}
              loadingMore={loadingMore}
              onLoadMore={loadMore}
              onOpenRun={props.onOpenRun}
              onOpenReport={props.onOpenReport}
              onStopRun={props.onStopRun}
              onRetryRun={props.onRetryRun}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function LoopRunsLoadError(): React.JSX.Element {
  return (
    <div className="rounded-card border border-border bg-card/40 px-4 py-10 text-center">
      <p className="text-[12.5px] text-foreground">Could not load this Loop&apos;s Runs.</p>
      <p className="mt-1 text-[11.5px] text-muted-foreground">
        Everything this Loop has done is still recorded on this computer.
      </p>
    </div>
  );
}
