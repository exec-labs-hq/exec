/** A terminal as a center Workspace surface, with agent recovery controls. */
import { agentStatusCopy } from '../../agents/public.js';
import type { AgentReason } from '../../../platform/tauri/terminal/catalog.js';
import { TerminalPane } from './TerminalPane.js';
import { restartTerminalSession, useTerminalSessionState } from '../runtime/useTerminalSessionState.js';
import type { TerminalLaunch } from '../runtime/session-owner/contracts.js';
import type { TerminalWorkerOutcome } from '../../../entities/workspace-tab/model/types.js';
import { useThreadRun } from '../../orchestration/public.js';
import { WorkerSettledCard } from './WorkerSettledCard.js';
import { ArchivedTerminalView } from './ArchivedTerminalView.js';

export interface TerminalViewProps {
  readonly slotId: string;
  readonly title: string;
  readonly threadId: string;
  readonly cwd: string;
  readonly launch?: TerminalLaunch;
  readonly workerOutcome?: TerminalWorkerOutcome;
  readonly pausedByArchive?: true;
  readonly onClose?: () => void;
  readonly onOpenBrowserUrl?: (url: string) => void;
}

function workerSentence(displayName: string, liveness?: string, failureCode?: string | null): string {
  if (failureCode === 'terminated_by_signal') {
    return `${displayName} process was terminated. No active terminal session is running.`;
  }
  if (failureCode) {
    return `${displayName} ended: ${failureCode}.`;
  }
  if (liveness === 'ready') {
    return `${displayName} finished its delegated task.`;
  }
  if (liveness === 'stopped') {
    return `${displayName} execution was stopped.`;
  }
  return `${displayName} finished.`;
}

export function TerminalView({
  slotId,
  title,
  threadId,
  cwd,
  launch = { kind: 'shell' },
  workerOutcome,
  pausedByArchive,
  onClose,
  onOpenBrowserUrl,
}: TerminalViewProps): React.JSX.Element {
  const session = useTerminalSessionState(threadId, slotId);
  const run = useThreadRun(threadId);
  const isAgent = launch.kind === 'agent' || launch.kind === 'agent-session';
  const isWorker = launch.kind === 'worker';
  const worker = isWorker && launch.workerId ? run?.workers.find((w) => w.id === launch.workerId) : null;
  const workerState = worker
    ? {
        liveness: worker.liveness,
        failureCode: worker.failureCode,
        report: worker.latestReport,
        reportSource: worker.latestReportSource ?? null,
        reportRevision: worker.latestReportRevision ?? null,
      }
    : workerOutcome;
  const isWorkerSettled = isWorker && (workerState?.liveness === 'stopped' || workerState?.liveness === 'failed' || workerState?.liveness === 'ready');
  const isQueuedWorker = isWorker && (!launch.ptyId || workerState?.liveness === 'queued');

  const displayName = isAgent
    ? (launch.kind === 'agent' ? launch.agentName : 'Agent Session')
    : (isWorker ? (launch.roleName || worker?.roleName || title) : title);

  const taskTitle = isWorker ? (worker?.title || launch.title || title) : title;
  const stopped = session?.state === 'closed' || isWorkerSettled;
  const starting = !isWorkerSettled && (session?.state === 'starting' || (session?.state === 'idle' && !isQueuedWorker));
  const failure = session?.lastFailure ?? (workerState?.liveness === 'failed' ? (workerState.failureCode ?? 'worker_failed') : null);
  const failureCopy = failure && isAgent ? agentStatusCopy(displayName, 'error', failure as AgentReason) : null;
  const canRestart = isAgent && stopped && failure !== 'definition_unavailable' && failure !== 'disabled';
  const hasOutput = (session?.outputBytes ?? 0) > 0;

  if (pausedByArchive) return <ArchivedTerminalView title={title} onClose={onClose} />;

  if (isQueuedWorker) {
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center bg-background p-6">
        <div className="flex max-w-md flex-col items-center gap-3 rounded-card border border-border bg-panel p-6 text-center shadow-panel">
          <div className="h-2 w-2 animate-ping rounded-full bg-primary" />
          <h3 className="text-sm font-semibold text-foreground">{displayName} (Queued)</h3>
          <p className="text-xs text-muted-foreground">
            This delegated worker is waiting in the queue for an execution slot. It will start automatically as soon as capacity is available.
          </p>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="mt-2 rounded-sm border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            >
              Close Tab
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (isWorker && stopped && !hasOutput) {
    return (
      <WorkerSettledCard
        displayName={displayName}
        title={taskTitle}
        liveness={workerState?.liveness}
        failureCode={workerState?.failureCode ?? (session?.lastFailure === 'terminal_closed' ? 'terminated_by_signal' : session?.lastFailure)}
        report={workerState?.report}
        reportSource={workerState?.reportSource}
        onClose={onClose}
        canRestart={false}
      />
    );
  }

  const statusSentence = isWorker
    ? workerSentence(displayName, workerState?.liveness, workerState?.failureCode)
    : (failureCopy ? failureCopy.sentence : `${displayName} finished.`);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="min-h-0 flex-1">
        <TerminalPane slotId={slotId} threadId={threadId} cwd={cwd} launch={launch} active bottomGutter="0px" onOpenBrowserUrl={onOpenBrowserUrl} />
      </div>
      {(isAgent || isWorker) && stopped ? (
        <div role="status" aria-live="polite" className="flex h-9 shrink-0 items-center gap-2 border-t border-border px-3 text-[11px]">
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{statusSentence}</span>
          {canRestart ? (
            <button
              type="button"
              onClick={() => restartTerminalSession(threadId, slotId)}
              className="shrink-0 rounded-sm px-2 py-1 text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
            >
              Restart
            </button>
          ) : null}
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="shrink-0 rounded-sm px-2 py-1 text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted"
            >
              Close
            </button>
          ) : null}
        </div>
      ) : null}
      {(isAgent || isWorker) && starting ? (
        <div role="status" aria-live="polite" className="flex h-9 shrink-0 items-center border-t border-border px-3 text-[11px] text-muted-foreground">
          {`Starting ${displayName}...`}
        </div>
      ) : null}
    </div>
  );
}
