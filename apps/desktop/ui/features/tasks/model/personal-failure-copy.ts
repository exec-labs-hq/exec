import type { WorkerView } from '../../orchestration/public.js';

/** Plain recovery wording. Provider text and raw codes never reach the person. */
export function personalFailureCause(worker: WorkerView): string | null {
  if (worker.liveness !== 'failed' && !(worker.liveness === 'stopped' && worker.failureCode)) return null;
  switch (worker.failureCode) {
    case 'rate_limited': return 'This agent reached its usage limit for now.';
    case 'app_restart':
    case 'interrupted_before_start': return 'Exec restarted before this finished.';
    case 'agent_unavailable': return 'This agent is not available right now.';
    case 'dependency_failed': return worker.waitingOn?.title
      ? `${worker.waitingOn.title} did not finish, so this could not start.`
      : 'Earlier work did not finish, so this could not start.';
    case 'terminated_by_signal': return 'This was interrupted before it finished.';
    default: return worker.liveness === 'failed' ? 'Something went wrong. Try again.' : null;
  }
}

/** A title becomes composer text only after it is flattened and bounded. */
export function composerTitle(title: string): string {
  return title.replace(/\s+/gu, ' ').trim().slice(0, 80);
}
