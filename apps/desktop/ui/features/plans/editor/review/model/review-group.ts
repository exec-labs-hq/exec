import type { PlanComment, PlanDetail, PlanReviewRun } from '../../../model/contracts.js';
import type { ReviewRunView } from '../../../../reviews/public.js';

/** A durable review submission, derived from its ordered individual runs. */
export interface ReviewBatch {
  id: string;
  createdAt: number;
  completedAt: number | null;
  state: 'completed' | 'running';
  runs: PlanReviewRun[];
}

/** Low-severity findings collapse past this count, so triage stays scannable. */
export const REVIEW_LOW_COLLAPSE_THRESHOLD = 5;

/** Service timestamps are ISO strings; display components consume epoch seconds. */
export function reviewEpoch(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
}

/** Group runs into submissions, newest first, without storing a second batch state. */
export function groupReviewBatches(detail: PlanDetail): ReviewBatch[] {
  const byBatch = new Map<string, PlanReviewRun[]>();
  for (const run of detail.reviewRuns) {
    const existing = byBatch.get(run.batchId);
    if (existing) existing.push(run);
    else byBatch.set(run.batchId, [run]);
  }
  return [...byBatch.entries()]
    .map(([id, runs]) => {
      const ordered = [...runs].sort((left, right) => left.reviewerOrder - right.reviewerOrder);
      const summary = detail.reviewBatches.find((batch) => batch.id === id);
      const terminal = ordered.every((run) => run.state !== 'queued' && run.state !== 'running');
      const completedAt = terminal
        ? ordered.reduce<number>((latest, run) => Math.max(latest, reviewEpoch(run.completedAt)), 0)
        : 0;
      return {
        id,
        createdAt: summary ? reviewEpoch(summary.createdAt) : reviewEpoch(ordered[0]?.createdAt),
        completedAt: completedAt || null,
        state: terminal ? ('completed' as const) : ('running' as const),
        runs: ordered,
      };
    })
    .sort((left, right) => right.createdAt - left.createdAt);
}

/** Shape a durable run for the shared review progress presentation. */
export function reviewRunViews(
  runs: readonly PlanReviewRun[],
  comments: readonly PlanComment[],
  labelFor: (harnessId: string) => string,
): ReviewRunView[] {
  return runs.map((run) => ({
    id: run.id,
    harnessLabel: labelFor(run.harnessId),
    modelLabel: run.modelId,
    state: run.state,
    reasonCode: run.reasonCode,
    startedAt: reviewEpoch(run.createdAt),
    completedAt: reviewEpoch(run.completedAt),
    commentCount: comments.filter((comment) => comment.aiRunId === run.id).length,
  }));
}
