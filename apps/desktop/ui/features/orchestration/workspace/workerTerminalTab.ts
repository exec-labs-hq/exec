import type { openTerminalTab } from '../../../entities/workspace-tab/model/terminal-tabs.js';
import type { WorkerView } from '../model/contracts.js';

/**
 * How a terminal worker's tab is bound to its session: the tab's launch carries the worker's own
 * PTY id, so showing the tab attaches to that running process and never starts another.
 * A worker still in the queue has no PTY yet, so it gets a placeholder slot until it starts.
 */
export function workerTerminalTabInput(
  worker: WorkerView,
  threadId: string,
): Parameters<typeof openTerminalTab>[1] {
  return {
    slotId: worker.terminalSlotId ?? `queued-${worker.id}`,
    title: worker.liveness === 'queued' ? `${worker.title} (Queued)` : worker.title,
    threadId,
    cwd: '',
    launch: {
      kind: 'worker',
      workerId: worker.id,
      roleId: worker.roleId,
      roleName: worker.roleName,
      ptyId: worker.terminalSlotId ?? null,
      title: worker.title,
    },
    workerOutcome: {
      liveness: worker.liveness,
      failureCode: worker.failureCode,
      report: worker.latestReport,
      reportSource: worker.latestReportSource ?? null,
      reportRevision: worker.latestReportRevision ?? null,
    },
    delegation: { workerId: worker.id, roleName: worker.roleName },
  };
}
