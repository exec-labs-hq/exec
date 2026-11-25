/** Connects the durable orchestration snapshot to the context-bar presentation. */
import { useCallback, useRef, useState } from 'react';

import { showErrorToast } from '../../../components/toast.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { orchestrationAcknowledgeRun, orchestrationResumeWakes } from '../api/runs.js';
import { workerChatSessionId, type WorkerView } from '../model/contracts.js';
import { runBarDismissKey, runForTab } from '../model/run-selection.js';
import { orchestrationTreeContext, type OrchestrationTreeNode } from '../model/tree.js';
import { useStopConfirmation } from '../runtime/useStopConfirmation.js';
import { useOrchestration } from '../runtime/useOrchestration.js';
import { OrchestrationContextBar } from './OrchestrationContextBar.js';
import { OrchestrationPanelSlot } from './OrchestrationPanelSlot.js';
import { StopConfirmationDialog } from './StopConfirmationDialog.js';

export interface OrchestrationContextBarHostProps {
  activeTab?: WorkspaceTab | null;
  activeConversationId?: string | null;
  onOpenConversation: (conversationId: string) => void;
  onOpenWorker: (worker: WorkerView) => void;
}

/** The worker or chat the active tab shows. */
function resolveTargetId(
  activeTab?: WorkspaceTab | null,
  activeConversationId?: string | null,
): string | null {
  if (activeTab?.kind === 'chat') {
    return activeTab.delegation?.workerId ?? activeTab.sessionId ?? activeConversationId ?? null;
  }
  if (activeTab?.kind === 'terminal') {
    return activeTab.delegation?.workerId
      ?? (activeTab.launch.kind === 'worker' ? activeTab.launch.workerId : null)
      ?? (activeTab.id.startsWith('worker-tab-') ? activeTab.id.slice('worker-tab-'.length) : null)
      ?? null;
  }
  return activeConversationId ?? null;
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
  const { runs = [], runsByThread, refresh, dismissContextBar, isContextBarDismissed } = useOrchestration();
  const stop = useStopConfirmation(refresh);
  const [viewAnchor, setViewAnchor] = useState<HTMLElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const requestAnchor = useCallback(() => containerRef.current, []);
  const allRuns = runs.length > 0 ? runs : Array.from(runsByThread.values());
  const targetId = resolveTargetId(activeTab, activeConversationId);

  const run = activeTab || activeConversationId
    ? runForTab(allRuns, { targetId, activeConversationId: activeConversationId ?? null, tabTitle: activeTab?.title ?? null })
    : null;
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
    : runBarDismissKey(run);
  if (isContextBarDismissed(dismissKey)) return null;

  const openNode = (node: OrchestrationTreeNode): void => {
    if (node.parentWorkerId === null) {
      if (run.parentConversationId) {
        onOpenConversation(run.parentConversationId);
      }
      return;
    }
    const chatSessionId = workerChatSessionId(node.worker);
    if (chatSessionId) {
      onOpenConversation(chatSessionId);
      return;
    }
    onOpenWorker(node.worker);
  };

  const stopTarget = context.node.worker;
  const isCheckingStop = stop.checkingWorkerId === stopTarget.id;
  const hasStopPreviewError = stop.previewErrorWorkerId === stopTarget.id;

  return (
    <div ref={containerRef}>
      <OrchestrationContextBar
        context={context}
        onView={(trigger) => setViewAnchor((open) => (open ? null : trigger))}
        viewOpen={viewAnchor !== null}
        {...(context.parent ? { onOpenParent: () => openNode(context.parent!) } : {})}
        onRequestStop={() => { void stop.requestStop(stopTarget); }}
        stopRequestState={isCheckingStop ? 'checking' : hasStopPreviewError ? 'error' : 'idle'}
        {...(context.shape !== 'leaf'
          ? {
            onContinue: () => {
              void orchestrationResumeWakes(run.runId, run.threadId)
                .then(() => refresh())
                .catch(() => {
                  showErrorToast("Couldn't resume agent run. Try again.", 'orch:resume-wakes');
                });
            },
          }
          : {})}
        onDismiss={() => {
          dismissContextBar(dismissKey);
          if (context.shape !== 'leaf') {
            void orchestrationAcknowledgeRun(run.runId, run.threadId)
              .then(() => refresh())
              .catch(() => {
                showErrorToast("Couldn't dismiss agent run notice. Try again.", 'orch:acknowledge');
              });
          }
        }}
      />
      <OrchestrationPanelSlot
        run={run}
        anchor={viewAnchor}
        requestAnchor={requestAnchor}
        onAnchorChange={setViewAnchor}
        onOpenConversation={onOpenConversation}
        onOpenWorker={onOpenWorker}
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
    </div>
  );
}
