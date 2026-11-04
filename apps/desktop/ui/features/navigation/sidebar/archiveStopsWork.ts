import type { TaskSummary } from '../../../entities/harness/model/tasks.js';
import type { RunView, WorkerLiveness } from '../../orchestration/public.js';

const LIVE_WORK = new Set<WorkerLiveness>([
  'queued', 'starting', 'working', 'waiting_for_children', 'needs_parent', 'quiet', 'stopping',
]);

/**
 * Archiving a task stops its work. True when the task itself is active, or its live
 * orchestration run still has descendant work, queued work or open questions.
 */
export function archiveStopsWork(task: Pick<TaskSummary, 'conversationId' | 'state'>, runs: readonly RunView[]): boolean {
  if (task.state !== 'idle') return true;
  return runs.some(run => run.parentConversationId === task.conversationId
    && run.workers.some(worker => LIVE_WORK.has(worker.liveness) || (worker.openQuestions ?? 0) > 0));
}
