/** A terminal as a center Workspace surface, with agent recovery controls. */
import { useLayoutEffect } from 'react';
import { agentStatusCopy } from '../../agents/public.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LazySurfaceBoundary, lazyWithRetry } from '../../../components/LazySurface.js';
import type { AgentReason } from '../../../platform/tauri/terminal/catalog.js';
import type { TerminalArtifactsPort } from '../model/artifacts.js';
import { TerminalArtifactsBadge } from './TerminalArtifactsBadge.js';
import {
  hasTauriTerminalRuntime,
  terminalOwner,
  writeOrBufferTerminalOutput,
} from '../runtime/terminalRuntime.js';
import { resetTerminalArtifactsSlot, useTerminalArtifacts } from '../runtime/useTerminalArtifacts.js';
import { restartTerminalSession, useTerminalSessionState } from '../runtime/useTerminalSessionState.js';
import type { TerminalLaunch } from '../runtime/session-owner/contracts.js';
import type { TerminalWorkerOutcome } from '../../../entities/workspace-tab/model/types.js';
import { useThreadRun } from '../../orchestration/public.js';
import { WorkerSettledCard } from './WorkerSettledCard.js';
import { ArchivedTerminalView } from './ArchivedTerminalView.js';

const LazyTerminalPane = lazyWithRetry(async () => ({
  default: (await import('./TerminalPane.js')).TerminalPane,
}));

export interface TerminalViewProps {
  readonly slotId: string;
  readonly title: string;
  readonly threadId: string;
  readonly cwd: string;
  readonly launch?: TerminalLaunch;
  readonly workerOutcome?: TerminalWorkerOutcome;
  readonly pausedByArchive?: true;
  readonly artifacts?: TerminalArtifactsPort | null;
  readonly onClose?: () => void;
  readonly onOpenBrowserUrl?: (url: string) => void;
}

function workerSentence(displayName: string, liveness?: string, failureCode?: string | null): string {
  if (failureCode === 'terminated_by_signal') {
    return `${displayName} process was terminated. No active terminal session is running.`;
  }
  if (failureCode) {
    return `${displayName} stopped unexpectedly.`;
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
  artifacts,
  onClose,
  onOpenBrowserUrl,
}: TerminalViewProps): React.JSX.Element {
  const session = useTerminalSessionState(threadId, slotId);
  const run = useThreadRun(threadId);
  const isAgent = launch.kind === 'agent' || launch.kind === 'agent-session';
  const isWorker = launch.kind === 'worker';
  const { artifacts: sessionArtifacts, refresh: refreshArtifacts } = useTerminalArtifacts(
    artifacts,
    (isAgent || isWorker) && !pausedByArchive,
    threadId,
    slotId,
  );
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
  // A worker with no process yet is queued, unless it already finished: then there is a result to
  // show, not a queue to wait in.
  const isQueuedWorker = isWorker && !isWorkerSettled && (!launch.ptyId || workerState?.liveness === 'queued');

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
  const isShellSpawnFailure = launch.kind === 'shell' && stopped && Boolean(failure) && !hasOutput;
  const shouldMountPane = !pausedByArchive && !isQueuedWorker && !isShellSpawnFailure && !(isWorker && stopped && !hasOutput);
  const workerPtyId = launch.kind === 'worker' ? launch.ptyId : null;

  useLayoutEffect(() => {
    if (!shouldMountPane || !hasTauriTerminalRuntime()) return;
    terminalOwner.retain(threadId, slotId, cwd, launch);
    terminalOwner.setDataHandler(
      threadId,
      slotId,
      cwd,
      (data) => writeOrBufferTerminalOutput(threadId, slotId, data),
      launch,
    );
    void terminalOwner.reveal(threadId, slotId, cwd, launch);
    return () => {
      terminalOwner.release(threadId, slotId);
    };
  }, [cwd, shouldMountPane, slotId, threadId, workerPtyId]);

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
              className="mt-2 rounded-sm border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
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

  if (isShellSpawnFailure) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center bg-background p-6">
        <p className="type-caption text-muted-foreground">Terminal unavailable</p>
        <ErrorNotice
          title="Couldn't start terminal"
          description="Try starting the terminal again."
          action={{ label: 'Try again', onClick: () => restartTerminalSession(threadId, slotId) }}
          secondaryAction={onClose ? { label: 'Close', onClick: onClose } : undefined}
        />
      </div>
    );
  }

  const statusSentence = isWorker
    ? workerSentence(displayName, workerState?.liveness, workerState?.failureCode)
    : (failureCopy ? failureCopy.sentence : `${displayName} finished.`);
  const showFloatingPill = (isAgent || isWorker) && Boolean(artifacts || stopped || starting);

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div className="min-h-0 flex-1">
        <LazySurfaceBoundary resetKeys={[threadId, slotId]} fallback={<div className="h-full w-full bg-background" aria-hidden="true" />}>
          <LazyTerminalPane slotId={slotId} threadId={threadId} cwd={cwd} launch={launch} active bottomGutter="0px" onOpenBrowserUrl={onOpenBrowserUrl} />
        </LazySurfaceBoundary>
      </div>
      {showFloatingPill ? (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-auto absolute right-3 bottom-2.5 z-20 flex max-w-[calc(100%-24px)] items-center gap-1 rounded-pill border border-border/80 bg-popover/90 p-0.5 text-[10.5px] shadow-floating backdrop-blur-md"
        >
          {(starting || stopped) ? (
            <span className="truncate px-2 py-0.5 text-muted-foreground">
              {starting ? `Starting ${displayName}...` : statusSentence}
            </span>
          ) : null}
          {artifacts && (
            <TerminalArtifactsBadge
              artifacts={sessionArtifacts}
              port={artifacts}
              onRefresh={refreshArtifacts}
            />
          )}
          {stopped && canRestart ? (
            <button
              type="button"
              onClick={() => {
                resetTerminalArtifactsSlot(threadId, slotId);
                restartTerminalSession(threadId, slotId);
              }}
              className="inline-flex h-5 shrink-0 items-center rounded-pill border border-border/70 bg-muted/60 px-2 text-[10.5px] font-medium text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:bg-muted"
            >
              Restart
            </button>
          ) : null}
          {stopped && onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-5 shrink-0 items-center rounded-pill px-2 text-[10.5px] font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
            >
              Close
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
