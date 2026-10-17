import type { E2eSeedState } from '../fixtures/seed-state.js';

type Orchestration = E2eSeedState['orchestration'];
type Worker = Orchestration['threadRun']['workers'][number];

export const STALE_STOP_ERROR = {
  code: 'stop_operation_stale',
  message: 'Worker hierarchy changed since preview; refresh before stopping.',
  retryable: false,
} as const;

const ACTIVE = new Set(['starting', 'working', 'waiting']);
const isActive = (worker: Worker): boolean => ACTIVE.has(worker.liveness);

function findWorker(orchestration: Orchestration, workerId: unknown): Worker {
  const worker = orchestration.threadRun.workers.find((candidate) => candidate.id === workerId);
  if (!worker) throw { code: 'not_found', message: 'That worker is no longer part of this work.', retryable: false };
  return worker;
}

/** Every worker below `workerId`, at any depth. */
export function descendantsOf(orchestration: Orchestration, workerId: string): Worker[] {
  const direct = orchestration.threadRun.workers.filter((worker) => worker.parentWorkerId === workerId);
  return direct.flatMap((worker) => [worker, ...descendantsOf(orchestration, worker.id)]);
}

/** Advances the version token whenever the worker hierarchy changes. */
export function bumpTreeVersion(orchestration: Orchestration): string {
  const current = Number(orchestration.treeVersion.replace(/^tv-/, ''));
  orchestration.treeVersion = `tv-${current + 1}`;
  return orchestration.treeVersion;
}

/** Spawns a worker as a hierarchy change, so earlier previews become stale. */
export function appendWorker(orchestration: Orchestration, worker: Worker): void {
  (orchestration.threadRun.workers as Worker[]).push(worker);
  bumpTreeVersion(orchestration);
}

export function stopPreview(orchestration: Orchestration, workerId: unknown) {
  const target = findWorker(orchestration, workerId);
  const activeBelow = descendantsOf(orchestration, target.id).filter(isActive);
  const targetKind = target.parentWorkerId === null
    ? 'root_orchestrator' as const
    : target.role === 'worker' ? 'leaf_worker' as const : 'sub_orchestrator' as const;
  return {
    runId: orchestration.threadRun.runId,
    workerId: target.id,
    targetKind,
    scope: targetKind === 'leaf_worker' ? 'worker' as const : 'subtree' as const,
    activeTargetCount: (isActive(target) ? 1 : 0) + activeBelow.length,
    activeDescendantCount: activeBelow.length,
    mayHavePartialChanges: true,
    treeVersion: orchestration.treeVersion,
  };
}

/** Rejects a missing or outdated version, then stops the target and everything below it. */
export function stopScope(orchestration: Orchestration, args: Record<string, unknown>) {
  const submitted = args.tree_version ?? args.treeVersion;
  if (submitted !== orchestration.treeVersion) throw { ...STALE_STOP_ERROR };
  const preview = stopPreview(orchestration, args.worker_id);
  const target = findWorker(orchestration, args.worker_id);
  for (const worker of [target, ...descendantsOf(orchestration, target.id)]) {
    if (isActive(worker)) (worker as { liveness: string }).liveness = 'stopped';
  }
  bumpTreeVersion(orchestration);
  return {
    operation: {
      operationId: 'stop-op-1', scope: preview.scope, state: 'completed' as const,
      targetCount: preview.activeTargetCount,
    },
    created: true,
  };
}
