import type { WorkerView } from '../../orchestration/public.js';

function resultCopy(worker: WorkerView): string {
  if (worker.latestReportSource === 'fallback') return 'Finished without a report';
  const receipt = worker.personalReceipt;
  if (!receipt || receipt.generation !== worker.generation) return 'Checking the result';
  if (receipt.source === 'fallback') return 'Finished without a report';
  if (receipt.source !== 'explicit') return 'Checking the result';
  if (receipt.status === 'partly_finished') return 'Partly finished';
  return receipt.status === 'ready' ? 'Ready' : 'Checking the result';
}

/** Provider activity titles and tool payloads never become personal progress copy. */
export function personalWorkCopy(worker: WorkerView): string {
  if ((worker.liveness === 'stopped' || worker.liveness === 'failed')
    && (worker.failureCode === 'app_restart' || worker.failureCode === 'interrupted_before_start')) return 'Work was interrupted';
  switch (worker.liveness) {
    case 'stopping': return 'Stopping';
    case 'stopped': return 'Stopped';
    case 'failed': return 'Could not finish';
  }
  if ((worker.openQuestions ?? 0) > 0) return 'Needs your answer';
  const receipt = worker.personalReceipt;
  if (receipt?.source === 'explicit' && receipt.generation === worker.generation) return resultCopy(worker);
  switch (worker.liveness) {
    case 'queued':
      if (worker.waitingOn?.kind === 'writer_busy') return 'Waiting for another change';
      if (worker.waitingOn?.kind === 'dependency_pending') return worker.waitingOn.title
        ? `Waiting for ${worker.waitingOn.title}` : 'Waiting for earlier work';
      return 'Queued';
    case 'starting': return 'Starting';
    case 'needs_parent': return 'Needs your answer';
    case 'ready': return resultCopy(worker);
    default: return 'Working';
  }
}
