/**
 * The one compact card that replaces a worktree leaf while it has active or
 * attention-needing delegation.
 *
 * It is a replacement for one leaf, not a new level of nesting and not an
 * accordion. Its body opens the parent chat; its agent cluster opens a popover
 * that lists the workers, and a worker row opens that worker's existing tab.
 * When the run is acknowledged it disappears and the ordinary leaf returns.
 *
 * Feature: `planning/features/2026-09-13-default-managed-chat-orchestration.md`.
 */
import { useRef, useState } from 'react';
import { HarnessIcon } from '../HarnessIcon.js';
import { WorkspacePopoverMenu, type WorkspaceMenuPosition } from '../WorkspacePopoverMenu.js';
import {
  livenessLabel,
  runAggregate,
  workingCount,
  type RunView,
  type WorkerView,
} from '../../shared/orchestration-types.js';

export function ActivityCard({
  run,
  threadTitle,
  branch,
  active,
  onOpenParent,
  onOpenWorker,
}: {
  run: RunView;
  threadTitle: string;
  branch: string | null;
  active: boolean;
  onOpenParent: () => void;
  onOpenWorker: (worker: WorkerView) => void;
}): React.JSX.Element {
  const [popover, setPopover] = useState<WorkspaceMenuPosition | null>(null);
  const clusterRef = useRef<HTMLButtonElement>(null);

  const aggregate = runAggregate(run);
  const working = workingCount(run);
  const status = cardStatus(run);
  const distinctHarnesses = Array.from(new Set(run.workers.map((worker) => worker.harnessId)));
  const shown = distinctHarnesses.slice(0, 3);
  const overflow = distinctHarnesses.length - shown.length;

  const openPopover = (): void => {
    const rect = clusterRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPopover({ x: rect.left, y: rect.bottom + 4 });
  };

  return (
    <div
      className={
        'mb-1 rounded-card border px-2 py-1.5 transition-colors ' +
        (aggregate === 'needs_parent'
          ? 'border-warning/40 bg-warning/5'
          : active
            ? 'border-border-strong bg-accent'
            : 'border-border bg-card/50')
      }
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenParent}
          aria-label={`${threadTitle}. ${status}. Open parent chat`}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${dotTone(aggregate)}`} />
          <span className="truncate text-[12.5px] font-medium text-foreground">{threadTitle}</span>
        </button>
      </div>
      {branch && (
        <p className="mt-0.5 truncate pl-3 text-[10.5px] text-muted-foreground">{branch}</p>
      )}
      <div className="mt-1 flex items-center gap-1.5 pl-3">
        <button
          type="button"
          ref={clusterRef}
          onClick={openPopover}
          aria-haspopup="menu"
          aria-expanded={popover !== null}
          aria-label={`${run.workers.length} ${run.workers.length === 1 ? 'worker' : 'workers'}. Show workers`}
          className="flex items-center gap-0.5 rounded-sm px-1 py-0.5 outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          {shown.map((harnessId) => (
            <HarnessIcon key={harnessId} harnessId={harnessId} label="" size="sm" />
          ))}
          {overflow > 0 && (
            <span className="text-[10.5px] text-muted-foreground">+{overflow}</span>
          )}
        </button>
        <span className="truncate text-[10.5px] text-muted-foreground">
          {working > 0 ? `${working} working` : status}
        </span>
      </div>

      {popover && (
        <WorkspacePopoverMenu
          target={popover}
          width={264}
          ariaLabel={`${threadTitle} workers`}
          trigger={() => clusterRef.current}
          onDismiss={() => setPopover(null)}
        >
          <div className="px-2 py-1.5 text-[11px] font-medium text-muted-foreground">{threadTitle}</div>
          {run.workers.map((worker) => (
            <button
              key={worker.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setPopover(null);
                onOpenWorker(worker);
              }}
              disabled={!worker.conversationId}
              className="flex w-full items-center gap-2 px-2 py-1.5 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted disabled:cursor-default disabled:opacity-60"
            >
              <HarnessIcon harnessId={worker.harnessId} label="" size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] text-foreground">{worker.roleName}</span>
                <span className="block truncate text-[10.5px] text-muted-foreground">{worker.title}</span>
              </span>
              <span className={`shrink-0 text-[10.5px] ${workerTone(worker)}`}>
                {livenessLabel(worker)}
              </span>
            </button>
          ))}
          <div role="separator" className="my-1 h-px bg-border" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setPopover(null);
              onOpenParent();
            }}
            className="flex w-full items-center px-2 py-1.5 text-left text-[12px] text-foreground outline-none transition-colors hover:bg-muted focus-visible:bg-muted"
          >
            Open parent chat
          </button>
        </WorkspacePopoverMenu>
      )}
    </div>
  );
}

/** The one aggregate line the card shows when nothing is actively working. */
function cardStatus(run: RunView): string {
  switch (runAggregate(run)) {
    case 'needs_parent':
      return 'A worker needs your decision';
    case 'working':
      return 'Working';
    case 'preparing':
      return 'Preparing workers';
    case 'ready':
      return 'Ready to review';
    case 'stopped':
      return 'Worker stopped';
  }
}

function workerTone(worker: WorkerView): string {
  switch (worker.liveness) {
    case 'needs_parent':
      return 'text-warning';
    case 'ready':
      return 'text-success';
    case 'stopped':
    case 'failed':
      return 'text-danger';
    default:
      return 'text-muted-foreground';
  }
}

function dotTone(aggregate: ReturnType<typeof runAggregate>): string {
  switch (aggregate) {
    case 'needs_parent':
      return 'bg-warning';
    case 'stopped':
      return 'bg-danger';
    case 'ready':
      return 'bg-success';
    case 'working':
    case 'preparing':
      return 'bg-primary';
  }
}
