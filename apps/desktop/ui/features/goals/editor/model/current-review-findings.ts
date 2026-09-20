import type { PlanComment, PlanReviewRun } from '../../model/contracts.js';

/**
 * Return unresolved AI findings from the newest completed batch for the
 * currently confirmed revision. Earlier or incomplete submissions are not
 * actionable current review state.
 */
export function currentReviewFindings(
  comments: readonly PlanComment[],
  runs: readonly PlanReviewRun[],
  confirmedRevisionId: string | null | undefined,
): PlanComment[] {
  if (!confirmedRevisionId) return [];
  const relevant = runs.filter((run) => run.planRevisionId === confirmedRevisionId);
  const batches = new Map<string, PlanReviewRun[]>();
  for (const run of relevant) {
    const existing = batches.get(run.batchId);
    if (existing) existing.push(run);
    else batches.set(run.batchId, [run]);
  }
  const completed = [...batches.values()].filter(
    (group) => group.every((run) => run.state !== 'queued' && run.state !== 'running'),
  );
  if (completed.length === 0) return [];
  const newest = completed.reduce((latest, group) =>
    (batchCompletedAt(group) > batchCompletedAt(latest) ? group : latest));
  const runIds = new Set(newest.map((run) => run.id));
  return comments.filter(
    (comment) => comment.source === 'ai'
      && comment.state !== 'resolved'
      && !!comment.aiRunId
      && runIds.has(comment.aiRunId),
  );
}

function batchCompletedAt(runs: readonly PlanReviewRun[]): number {
  return runs.reduce((latest, run) => {
    const parsed = run.completedAt ? Date.parse(run.completedAt) : 0;
    return Number.isNaN(parsed) ? latest : Math.max(latest, parsed);
  }, 0);
}

/** Deterministic severity-first ordering for the generated notes file. */
export function byReviewFindingSeverityThenId(left: PlanComment, right: PlanComment): number {
  const rank = (comment: PlanComment): number =>
    comment.severity === 'high' ? 0 : comment.severity === 'med' ? 1 : 2;
  if (rank(left) !== rank(right)) return rank(left) - rank(right);
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}
