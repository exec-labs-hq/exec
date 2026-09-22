/**
 * What a worktree row in the sidebar is allowed to claim.
 *
 * Every value here is derived from an authoritative orchestration snapshot and
 * the thread's own flags. A row that invents an agent, a count, or a status is
 * worse than a row that shows nothing: the sidebar is where people decide
 * whether anything needs them.
 */
import { runAggregate, type RunView } from '../../../orchestration/model/contracts.js';
import type { PopoverWorkerItem } from '../SidebarAgentPopover.js';
import type { WorktreeStatus } from '../SidebarStatusIcon.js';

/** The thread flags the status derivation reads. Nothing else is relevant. */
export interface WorktreeActivityThread {
  activity?: unknown;
  queued?: unknown;
}

/** Real delegated workers of a run, in the shape the popover renders. */
export function workerItems(run: RunView | undefined): PopoverWorkerItem[] {
  if (!run) return [];
  return run.workers.map((worker) => ({
    id: worker.id,
    harnessId: worker.harnessId,
    roleName: worker.roleName,
    title: worker.title,
    status: workerStatus(worker.liveness),
    statusLabel: workerStatusLabel(worker.liveness),
    conversationId: worker.conversationId,
  }));
}

/** The single status a worktree row reports, in priority order. */
export function deriveWorktreeStatus(
  run: RunView | undefined,
  thread: WorktreeActivityThread | null,
  workers: readonly PopoverWorkerItem[],
): WorktreeStatus {
  const aggregate = run ? runAggregate(run) : null;

  if (
    workers.some((worker) => worker.status === 'needs_input') ||
    run?.workers.some((worker) => worker.liveness === 'failed') === true ||
    aggregate === 'needs_parent'
  ) {
    return { state: 'attention', label: 'Needs input' };
  }

  if (aggregate === 'stopping') return { state: 'working', label: 'Stopping work' };

  if (
    workers.some((worker) => worker.status === 'working') ||
    aggregate === 'working' ||
    aggregate === 'waiting_for_children' ||
    aggregate === 'preparing' ||
    Boolean(thread?.activity)
  ) {
    return { state: 'working', label: 'Working' };
  }

  if (thread?.queued) return { state: 'queued', label: 'Queued' };

  // Parked means work exists and none of it is moving. With no workers at all
  // there is nothing to be parked, so the row stays plainly ready.
  if (aggregate === 'stopped') return { state: 'parked', label: 'Worker stopped' };
  if (workers.length > 0 && workers.every((worker) => worker.status === 'idle')) {
    return { state: 'parked', label: 'Parked' };
  }

  return { state: 'ready', label: 'Ready' };
}

function workerStatus(liveness: RunView['workers'][number]['liveness']): PopoverWorkerItem['status'] {
  if (liveness === 'needs_parent') return 'needs_input';
  if (liveness === 'working' || liveness === 'starting' || liveness === 'waiting_for_children' || liveness === 'stopping') return 'working';
  return 'idle';
}

function workerStatusLabel(liveness: RunView['workers'][number]['liveness']): string {
  switch (liveness) {
    case 'needs_parent': return 'Needs input';
    case 'working': return 'Working';
    case 'waiting_for_children': return 'Waiting for workers';
    case 'starting': return 'Starting';
    case 'queued': return 'Queued';
    case 'quiet': return 'Quiet';
    case 'ready': return 'Ready';
    case 'stopping': return 'Stopping';
    case 'stopped': return 'Stopped';
    case 'failed': return 'Failed';
  }
}
