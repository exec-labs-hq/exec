import type { StopOperationStart, StopPreview, WorkerLiveness } from '../model/contracts.js';
import { invokeFinite } from '../../../platform/tauri/client.js';

/**
 * One worker reduced to what a caller needs in order to decide whether to
 * read further. Deliberately not the full `WorkerView`.
 */
export interface WorkerDigest {
  workerId: string;
  execTaskId: string | null;
  roleName: string;
  title: string;
  liveness: WorkerLiveness;
  generation: number;
  holdsWriteLease: boolean;
  /** Unacknowledged mailbox entries on the current generation. */
  pendingMail: number;
  /** How long a still-queued request has waited. Null once it has started. */
  queuedForMs: number | null;
  updatedAtMs: number;
  cursor: string;
}

export interface WorkerDigestPage {
  workers: WorkerDigest[];
  /** Pass back as `since` to read only what changed after this page. */
  cursor: string;
  hasMore: boolean;
}

/** The cursor that precedes every row. */
export const WORKER_DIGEST_START = '0:';

/**
 * Workers whose state changed after `since`.
 *
 * Cost is proportional to what changed, not to how much work the run has
 * ever done, so this stays usable on a run that has accumulated hundreds of
 * settled workers.
 */
export const orchestrationListWorkers = (
  threadId: string,
  since: string = WORKER_DIGEST_START,
  limit?: number,
): Promise<WorkerDigestPage> =>
  invokeFinite('run_list_workers', {
    thread_id: threadId,
    since,
    ...(limit === undefined ? {} : { limit }),
  });

/** End a worker, including a parent question whose answer delivery is uncertain. */
export const orchestrationStopWorker = (workerId: string): Promise<void> =>
  invokeFinite('orchestration_stop_worker', { worker_id: workerId });

/** Read the daemon-calculated scope before rendering a destructive confirmation. */
export const orchestrationStopPreview = (workerId: string): Promise<StopPreview> =>
  invokeFinite('orchestration_stop_preview', { worker_id: workerId });

/** Accept one version-fenced stop intent. The scheduler performs bounded teardown. */
export const orchestrationStopScope = (
  workerId: string,
  treeVersion: string,
): Promise<StopOperationStart> =>
  invokeFinite('orchestration_stop_scope', {
    worker_id: workerId,
    tree_version: treeVersion,
  });
