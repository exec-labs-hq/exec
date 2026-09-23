import { useEffect, useState } from 'react';
import { HarnessIcon } from '../../../agents/public.js';
import { orchestrationGetThread } from '../../../orchestration/api.js';
import type { WorkerView } from '../../../orchestration/model/contracts.js';
import { useOptionalOrchestration } from '../../../orchestration/public.js';
import { goalTabListWorkers } from '../../api/goal-tab.js';
import type { DisplayGoalBoardItem } from '../../model/goal-board.js';
import { formatHarnessName } from '../../model/harness-name.js';

export interface InspectorWorkerItem {
  id: string;
  harnessId: string;
  title: string;
  roleName: string;
  liveness: string;
}

export interface GoalInspectorWorkersProps {
  item: DisplayGoalBoardItem;
  onWorkersChange?: (count: number) => void;
}

/**
 * Modern, centered Delegated Workers panel for the SideNav Inspector.
 * Displays all active and completed workers with coding agent vendor icons,
 * role titles, and centered Astryx status badges.
 */
export function GoalInspectorWorkers({ item, onWorkersChange }: GoalInspectorWorkersProps): React.JSX.Element | null {
  const orchestration = useOptionalOrchestration();
  const isLocal = item.isLocal !== false;
  const localRun = isLocal ? item.latestRun : null;
  const threadId = localRun?.threadId ?? null;
  const localWorkers = isLocal ? item.localWorkers : null;
  const hasLocalDelegation = Boolean(localWorkers && (localWorkers.working > 1 || localWorkers.queued > 0));

  const activeRun = threadId && orchestration?.runsByThread ? orchestration.runsByThread.get(threadId) : null;
  const activeWorkers: WorkerView[] = activeRun?.workers.filter(
    (w: WorkerView) => w.parentWorkerId !== null || (w.role === 'worker' && activeRun.workers.length > 1)
  ) ?? [];

  const [asyncWorkers, setAsyncWorkers] = useState<InspectorWorkerItem[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!threadId) {
      setAsyncWorkers(null);
      return;
    }

    async function loadWorkers(): Promise<void> {
      try {
        const runView = await orchestrationGetThread(threadId!);
        if (cancelled) return;
        if (runView && runView.workers.length > 0) {
          const filtered = runView.workers.filter(
            (w) => w.parentWorkerId !== null || (w.role === 'worker' && runView.workers.length > 1)
          );
          if (filtered.length > 0) {
            const mapped: InspectorWorkerItem[] = filtered.map((w: WorkerView) => ({
              id: w.id,
              harnessId: w.harnessId,
              title: w.title,
              roleName: w.roleName || (w.role === 'orchestrator' ? 'Orchestrator' : 'Worker'),
              liveness: w.liveness,
            }));
            setAsyncWorkers(mapped);
            return;
          }
          setAsyncWorkers([]);
          return;
        }

        const tabWorkers = await goalTabListWorkers(threadId!);
        if (cancelled) return;
        if (tabWorkers && tabWorkers.workers.length > 0) {
          const childTabWorkers = tabWorkers.workers.filter(
            (tw) => tw.roleName !== 'Orchestrator' || tabWorkers.workers.length > 1
          );
          if (childTabWorkers.length > 0 && tabWorkers.workers.length > 1) {
            const mapped: InspectorWorkerItem[] = childTabWorkers.map((tw) => ({
              id: tw.workerId,
              harnessId: item.harnessId ?? 'codex',
              title: tw.title,
              roleName: tw.roleName,
              liveness: tw.liveness,
            }));
            setAsyncWorkers(mapped);
            return;
          }
          setAsyncWorkers([]);
          return;
        }
      } catch {
        // Fall back gracefully to live or local counts
      }
    }

    void loadWorkers();
    return () => {
      cancelled = true;
    };
  }, [threadId, item.harnessId]);

  // Combine resolved worker items
  let workers: InspectorWorkerItem[] = [];
  if (asyncWorkers !== null) {
    workers = asyncWorkers;
  } else if (activeWorkers.length > 0) {
    workers = activeWorkers.map((w) => ({
      id: w.id,
      harnessId: w.harnessId,
      title: w.title,
      roleName: w.roleName || (w.role === 'orchestrator' ? 'Orchestrator' : 'Worker'),
      liveness: w.liveness,
    }));
  } else if (hasLocalDelegation) {
    // Immediate fallback while async data loads or for offline/mock projections
    const delegatedCount = Math.max(1, (localWorkers?.working ?? 2) - 1);
    workers = Array.from({ length: delegatedCount }, (_, idx) => ({
      id: `fallback-worker-${idx + 1}`,
      harnessId: item.harnessId ?? 'codex',
      title: localRun?.briefSnapshot || item.goal.title,
      roleName: 'Worker',
      liveness: 'working',
    }));
  }

  useEffect(() => {
    onWorkersChange?.(workers.length);
  }, [workers.length, onWorkersChange]);

  if (workers.length === 0) return null;

  return (
    <div className="space-y-2" data-goal-inspector-workers>
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground">Delegated workers</span>
        <span className="rounded-full bg-muted/60 px-2 py-0.5 type-micro font-medium text-muted-foreground tabular-nums">
          {workers.length}
        </span>
      </div>
      <div className="space-y-1.5">
        {workers.map((worker) => (
          <div
            key={worker.id}
            className="flex items-center justify-between gap-3 rounded-card border border-border/50 bg-muted/20 px-3 py-2.5 transition-colors hover:border-border-strong hover:bg-muted/30"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex size-7 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-card shadow-2xs">
                <HarnessIcon harnessId={worker.harnessId} label={formatHarnessName(worker.harnessId)} size="sm" />
              </div>
              <div className="flex min-w-0 flex-1 flex-col justify-center">
                <span className="truncate text-[12.5px] font-medium text-foreground leading-tight" title={worker.title}>
                  {worker.title}
                </span>
                <span className="truncate type-micro text-muted-foreground leading-tight capitalize">
                  {worker.roleName}
                </span>
              </div>
            </div>
            <div className="flex shrink-0 items-center justify-center">
              <WorkerLivenessBadge liveness={worker.liveness} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function WorkerLivenessBadge({ liveness }: { liveness: string }): React.JSX.Element {
  const norm = liveness.toLowerCase();
  if (norm === 'working' || norm === 'waiting_for_children') {
    return (
      <span className="inline-flex items-center justify-center rounded-sm border border-primary/20 bg-primary/10 px-2 py-0.5 type-micro font-medium text-primary">
        Working
      </span>
    );
  }
  if (norm === 'needs_parent' || norm === 'review') {
    return (
      <span className="inline-flex items-center justify-center rounded-sm border border-warning/20 bg-warning/10 px-2 py-0.5 type-micro font-medium text-warning">
        Needs review
      </span>
    );
  }
  if (norm === 'ready' || norm === 'succeeded' || norm === 'done') {
    return (
      <span className="inline-flex items-center justify-center rounded-sm border border-success/20 bg-success/10 px-2 py-0.5 type-micro font-medium text-success">
        Done
      </span>
    );
  }
  if (norm === 'queued') {
    return (
      <span className="inline-flex items-center justify-center rounded-sm border border-border/60 bg-muted/50 px-2 py-0.5 type-micro font-medium text-muted-foreground">
        Queued
      </span>
    );
  }
  if (norm === 'starting') {
    return (
      <span className="inline-flex items-center justify-center rounded-sm border border-primary/20 bg-primary/10 px-2 py-0.5 type-micro font-medium text-primary">
        Starting
      </span>
    );
  }
  return (
    <span className="inline-flex items-center justify-center rounded-sm border border-border/40 bg-muted/30 px-2 py-0.5 type-micro font-medium text-muted-foreground">
      Stopped
    </span>
  );
}
