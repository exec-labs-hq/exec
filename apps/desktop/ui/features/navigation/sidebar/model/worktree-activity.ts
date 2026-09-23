/**
 * What a worktree row in the sidebar is allowed to claim.
 *
 * Every value here is derived from an authoritative orchestration snapshot and
 * the thread's own flags. A row that invents an agent, a count, or a status is
 * worse than a row that shows nothing: the sidebar is where people decide
 * whether anything needs them.
 */
import { formatHarnessName } from '../../../goals/model/harness-name.js';
import { runAggregate, type RunView } from '../../../orchestration/model/contracts.js';
import type { PopoverWorkerItem } from '../SidebarAgentPopover.js';
import type { WorktreeStatus } from '../SidebarStatusIcon.js';

/** The thread flags the status derivation reads. Nothing else is relevant. */
export interface WorktreeActivityThread {
  activity?: unknown;
  queued?: unknown;
}

/** Real delegated workers or thread coding agents, in the shape the popover renders. */
export function workerItems(run: RunView | undefined, threadAgents: string[] = []): PopoverWorkerItem[] {
  const items: PopoverWorkerItem[] = [];
  const coveredHarnesses = new Set<string>();

  if (run && run.workers.length > 0) {
    for (const worker of run.workers) {
      coveredHarnesses.add(worker.harnessId);
      items.push({
        id: worker.id,
        harnessId: worker.harnessId,
        roleName: worker.roleName || (worker.role === 'orchestrator' ? 'Orchestrator' : 'Worker'),
        title: worker.title,
        status: workerStatus(worker.liveness),
        statusLabel: workerStatusLabel(worker.liveness),
        conversationId: worker.conversationId,
      });
    }
  }

  // Any additional coding agents used in chat conversations on this thread
  for (const harnessId of threadAgents) {
    if (!coveredHarnesses.has(harnessId)) {
      items.push({
        id: `agent-${harnessId}`,
        harnessId,
        roleName: formatHarnessName(harnessId),
        title: 'Chat session',
        status: 'idle',
        statusLabel: 'Done',
        conversationId: null,
      });
    }
  }

  return items;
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
    return { state: 'attention', label: 'Needs approval' };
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
  if (aggregate === 'stopped') return { state: 'parked', label: 'Stopped' };
  if (workers.length > 0 && workers.every((worker) => worker.status === 'idle')) {
    return { state: 'parked', label: 'Stopped' };
  }

  return { state: 'ready', label: 'Done' };
}

function workerStatus(liveness: RunView['workers'][number]['liveness']): PopoverWorkerItem['status'] {
  if (liveness === 'needs_parent') return 'needs_input';
  if (liveness === 'working' || liveness === 'starting' || liveness === 'waiting_for_children' || liveness === 'stopping') return 'working';
  return 'idle';
}

function workerStatusLabel(liveness: RunView['workers'][number]['liveness']): string {
  switch (liveness) {
    case 'needs_parent': return 'Needs approval';
    case 'working': return 'Working';
    case 'waiting_for_children': return 'Waiting for workers';
    case 'starting': return 'Starting';
    case 'queued': return 'Queued';
    case 'quiet': return 'Quiet';
    case 'ready': return 'Done';
    case 'stopping': return 'Stopping';
    case 'stopped': return 'Stopped';
    case 'failed': return 'Failed';
  }
}

/**
 * Formats git line additions and deletions into compact human-readable strings.
 * E.g., 500 -> '500', 1000 -> '1k', 1200 -> '1.2k', 10000 -> '10k', 52000 -> '52k'.
 */
export function formatDiffCount(count: number): string {
  if (count < 1000) return `${count}`;
  if (count < 10000) {
    const formatted = (count / 1000).toFixed(1).replace(/\.0$/, '');
    return `${formatted}k`;
  }
  if (count < 1000000) {
    return `${Math.round(count / 1000)}k`;
  }
  const formatted = (count / 1000000).toFixed(1).replace(/\.0$/, '');
  return `${formatted}m`;
}
