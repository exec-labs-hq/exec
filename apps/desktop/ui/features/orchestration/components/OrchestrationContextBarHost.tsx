/** Connects the durable orchestration snapshot to the context-bar presentation. */
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { orchestrationAcknowledgeRun, orchestrationResumeWakes } from '../api/runs.js';
import type { RunView, WorkerView } from '../model/contracts.js';
import { orchestrationTreeContext, type OrchestrationTreeNode } from '../model/tree.js';
import { useStopConfirmation } from '../runtime/useStopConfirmation.js';
import { useOrchestration } from '../runtime/useOrchestration.js';
import { OrchestrationContextBar } from './OrchestrationContextBar.js';
import { StopConfirmationDialog } from './StopConfirmationDialog.js';

export interface OrchestrationContextBarHostProps {
  activeTab?: WorkspaceTab | null;
  activeConversationId?: string | null;
  onOpenConversation: (conversationId: string) => void;
  onOpenWorker: (worker: WorkerView) => void;
}

function resolveTargetAndThread(
  activeTab?: WorkspaceTab | null,
  activeConversationId?: string | null,
): { targetId: string | null; threadId: string | null } {
  if (activeTab) {
    if (activeTab.kind === 'chat') {
      const targetId = activeTab.delegation?.workerId ?? activeTab.sessionId ?? activeConversationId ?? null;
      return { targetId, threadId: activeTab.threadId ?? null };
    }
    if (activeTab.kind === 'terminal') {
      const targetId = activeTab.delegation?.workerId
        ?? (activeTab.launch.kind === 'worker' ? activeTab.launch.workerId : null)
        ?? (activeTab.id.startsWith('worker-tab-') ? activeTab.id.slice('worker-tab-'.length) : null)
        ?? null;
      return { targetId, threadId: activeTab.threadId ?? null };
    }
  }
  return { targetId: activeConversationId ?? null, threadId: null };
}

/**
 * Does not render legacy snapshots. The control-plane fields are a hard
 * boundary: until parentWorkerId, role, and headline arrive together, the
 * console keeps the workspace calm instead of fabricating a hierarchy.
 */
export function OrchestrationContextBarHost({
  activeTab,
  activeConversationId,
  onOpenConversation,
  onOpenWorker,
}: OrchestrationContextBarHostProps): React.JSX.Element | null {
  const { runs = [], runsByThread, nowMs, refresh, dismissContextBar, isContextBarDismissed } = useOrchestration();
  const stop = useStopConfirmation(refresh);
  const allRuns = runs.length > 0 ? runs : Array.from(runsByThread.values());
  const { targetId, threadId } = resolveTargetAndThread(activeTab, activeConversationId);

  let run: RunView | null = null;
  if (targetId || activeConversationId || activeTab) {
    const tabTitle = activeTab?.title;
    run = allRuns.find(
      (candidate) =>
        (targetId && candidate.parentConversationId === targetId)
        || (activeConversationId && candidate.parentConversationId === activeConversationId)
        || candidate.workers.some(
          (w: WorkerView) =>
            (targetId && (w.id === targetId || w.conversationId === targetId))
            || (activeConversationId && w.conversationId === activeConversationId)
            || (tabTitle && w.title === tabTitle),
        ),
    ) ?? null;
  }
  if (!run && threadId) {
    const threadRuns = allRuns.filter((r) => r.threadId === threadId);
    run = threadRuns.find((r) => r.workers.some((w: WorkerView) => w.role === 'worker'))
      ?? threadRuns[threadRuns.length - 1]
      ?? runsByThread.get(threadId)
      ?? null;
  }
  if (!run) return null;

  let context = orchestrationTreeContext(run, targetId);
  if (!context && activeTab) {
    const matchedWorker = run.workers.find(
      (w: WorkerView) =>
        (targetId && (w.id === targetId || w.conversationId === targetId))
        || (activeConversationId && w.conversationId === activeConversationId)
        || (activeTab.title && w.title === activeTab.title),
    );
    if (matchedWorker && matchedWorker.role === 'worker') {
      const rootWorker = run.workers.find((w: WorkerView) => w.role === 'orchestrator' || w.parentWorkerId === null);
      if (rootWorker) {
        const rootNode: OrchestrationTreeNode = {
          worker: rootWorker,
          parentWorkerId: null,
          role: 'orchestrator',
          headline: rootWorker.headline ?? null,
          depth: 0,
          children: [],
        };
        const workerNode: OrchestrationTreeNode = {
          worker: matchedWorker,
          parentWorkerId: rootWorker.id,
          role: 'worker',
          headline: matchedWorker.headline ?? null,
          depth: 1,
          children: [],
        };
        context = {
          run,
          node: workerNode,
          parent: rootNode,
          children: [],
          shape: 'leaf',
        };
      }
    }
  }
  if (!context) return null;

  const dismissKey = context.shape === 'leaf'
    ? `${run.runId}:${context.node.worker.id}`
    : run.runId;
  if (isContextBarDismissed(dismissKey)) return null;

  const openNode = (node: OrchestrationTreeNode): void => {
    if (node.parentWorkerId === null) {
      if (run.parentConversationId) {
        onOpenConversation(run.parentConversationId);
      }
      return;
    }
    if (node.worker.conversationId) {
      onOpenConversation(node.worker.conversationId);
      return;
    }
    onOpenWorker(node.worker);
  };

  const stopTarget = context.node.worker;
  const isCheckingStop = stop.checkingWorkerId === stopTarget.id;
  const hasStopPreviewError = stop.previewErrorWorkerId === stopTarget.id;

  return (
    <>
      <OrchestrationContextBar
        context={context}
        nowMs={nowMs}
        onOpenWorker={onOpenWorker}
        {...(context.parent ? { onOpenParent: () => openNode(context.parent!) } : {})}
        onRequestStop={() => { void stop.requestStop(stopTarget); }}
        stopRequestState={isCheckingStop ? 'checking' : hasStopPreviewError ? 'error' : 'idle'}
        {...(context.shape !== 'leaf'
          ? {
            onContinue: () => { void orchestrationResumeWakes(run.runId, run.threadId).then(() => refresh()); },
          }
          : {})}
        onDismiss={() => {
          dismissContextBar(dismissKey);
          if (context.shape !== 'leaf') {
            void orchestrationAcknowledgeRun(run.runId, run.threadId).then(() => refresh());
          }
        }}
      />
      <StopConfirmationDialog
        preview={stop.dialog?.preview ?? null}
        targetTitle={stop.dialog?.target.title ?? ''}
        checking={stop.dialog !== null && stop.checkingWorkerId === stop.dialog.target.id}
        pending={stop.confirming}
        error={stop.dialog?.error ?? null}
        canConfirm={stop.dialog?.canRetry ?? false}
        needsPreviewRefresh={stop.dialog?.needsPreviewRefresh ?? false}
        onCancel={stop.cancelStop}
        onConfirm={() => { void stop.confirmStop(); }}
      />
    </>
  );
}
