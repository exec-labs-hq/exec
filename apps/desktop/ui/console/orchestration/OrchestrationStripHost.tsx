/**
 * Chooses and renders the right delegation strip for the active chat tab.
 *
 * A chat is either a parent of a run, a delegated worker, or neither. This reads
 * the one shared orchestration snapshot to decide which, so the strip is absent
 * for an ordinary independent chat and never guesses from the tab alone.
 *
 * Feature: `planning/features/2026-09-13-default-managed-chat-orchestration.md`.
 */
import { orchestrationAcknowledgeRun } from '../../shared/ipc.js';
import { runAggregate } from '../../shared/orchestration-types.js';
import {
  useOrchestration,
  useRunForParent,
  useWorkerForConversation,
} from './useOrchestration.js';
import { ParentOrchestrationStrip, WorkerContextStrip } from './OrchestrationStrip.js';

export function OrchestrationStripHost({
  activeConversationId,
  onOpenConversation,
}: {
  activeConversationId: string | null;
  /** Open (or focus) a chat tab for one conversation id. */
  onOpenConversation: (conversationId: string) => void;
}): React.JSX.Element | null {
  const { nowMs, refresh } = useOrchestration();
  const parentRun = useRunForParent(activeConversationId);
  const asWorker = useWorkerForConversation(activeConversationId);

  if (parentRun) {
    const aggregate = runAggregate(parentRun);
    const openWorkers = (): void => {
      const withTab = parentRun.workers.find((worker) => worker.conversationId);
      if (withTab?.conversationId) onOpenConversation(withTab.conversationId);
    };
    // Only offer to dismiss once nothing is still running: acknowledging live
    // work would hide a worker that still needs somebody.
    const canAcknowledge = aggregate === 'ready' || aggregate === 'stopped';
    return (
      <ParentOrchestrationStrip
        run={parentRun}
        nowMs={nowMs}
        onOpenWorkers={openWorkers}
        {...(canAcknowledge
          ? {
              onAcknowledge: () => {
                void orchestrationAcknowledgeRun(parentRun.runId, parentRun.threadId).then(() =>
                  refresh(),
                );
              },
            }
          : {})}
      />
    );
  }

  if (asWorker) {
    return (
      <WorkerContextStrip
        worker={asWorker.worker}
        parentTitle={asWorker.run.parentTitle}
        nowMs={nowMs}
        onOpenParent={() => onOpenConversation(asWorker.run.parentConversationId)}
      />
    );
  }

  return null;
}
