/**
 * Chooses the delegation strip for the active chat tab from the shared
 * orchestration snapshot. The caller retains tab navigation ownership.
 */
import { orchestrationAcknowledgeRun } from '../api/runs.js';
import { runAggregate } from '../model/contracts.js';
import { useOrchestration, useRunForParent, useWorkerForConversation } from '../runtime/useOrchestration.js';
import { ParentOrchestrationStrip, WorkerContextStrip } from './OrchestrationStrip.js';

export interface OrchestrationStripHostProps {
  activeConversationId: string | null;
  onOpenConversation: (conversationId: string) => void;
}

export function OrchestrationStripHost({ activeConversationId, onOpenConversation }: OrchestrationStripHostProps): React.JSX.Element | null {
  const { nowMs, refresh } = useOrchestration();
  const parentRun = useRunForParent(activeConversationId);
  const asWorker = useWorkerForConversation(activeConversationId);
  if (parentRun) {
    const aggregate = runAggregate(parentRun);
    const canAcknowledge = aggregate === 'ready' || aggregate === 'stopped';
    return <ParentOrchestrationStrip
      run={parentRun}
      nowMs={nowMs}
      onOpenWorkers={() => {
        const conversationId = parentRun.workers.find((worker) => worker.conversationId)?.conversationId;
        if (conversationId) onOpenConversation(conversationId);
      }}
      {...(canAcknowledge ? { onAcknowledge: () => { void orchestrationAcknowledgeRun(parentRun.runId, parentRun.threadId).then(() => refresh()); } } : {})}
    />;
  }
  if (asWorker) return <WorkerContextStrip worker={asWorker.worker} parentTitle={asWorker.run.parentTitle} nowMs={nowMs} onOpenParent={() => onOpenConversation(asWorker.run.parentConversationId)} />;
  return null;
}
