import type { ChatWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { useOptionalOrchestration } from '../runtime/useOrchestration.js';
import { WorkerOutcomeCard } from './WorkerOutcomeCard.js';

/** Read-only until native admission supplies the worker's actual conversation. */
export function ManagedWorkerState({ tab, onClose, onOpenConversation }: {
  tab: ChatWorkspaceTab;
  onClose?: () => void;
  onOpenConversation?: (id: string) => void;
}): React.JSX.Element {
  const orchestration = useOptionalOrchestration();
  const runs = orchestration?.runs?.length ? orchestration.runs : [...(orchestration?.runsByThread.values() ?? [])];
  const run = runs.find((candidate) => candidate.threadId === tab.threadId
    && candidate.workers.some((worker) => worker.id === tab.delegation?.workerId));
  const worker = run?.workers.find((candidate) => candidate.id === tab.delegation?.workerId);
  const parent = run?.workers.find((candidate) => candidate.id === worker?.parentWorkerId);
  const parentId = parent?.parentWorkerId === null ? run?.parentConversationId : parent?.conversationId;

  return <WorkerOutcomeCard
    displayName={worker?.roleName || tab.delegation?.roleName || 'Agent'}
    title={worker?.title ?? tab.title}
    liveness={worker?.liveness ?? tab.workerOutcome?.liveness}
    failureCode={worker ? worker.failureCode : tab.workerOutcome?.failureCode}
    report={worker ? worker.latestReport : tab.workerOutcome?.report}
    reportSource={worker ? worker.latestReportSource : tab.workerOutcome?.reportSource}
    onClose={onClose}
    onOpenParent={parentId && onOpenConversation ? () => onOpenConversation(parentId) : undefined}
  />;
}
