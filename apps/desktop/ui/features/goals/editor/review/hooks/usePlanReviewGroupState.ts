import { useMemo, useState } from 'react';

import { SEVERITY_ORDER, useDisplayClock } from '../../../../reviews/public.js';
import type { PlanReview } from '../../hooks/usePlanReview.js';
import type { PlanComment, PlanDetail } from '../../../model/contracts.js';
import { groupReviewBatches, REVIEW_LOW_COLLAPSE_THRESHOLD } from '../model/review-group.js';

/** Derives the active review, finding severity groups, and low-finding disclosure state. */
export function usePlanReviewGroupState({ detail, review }: { detail: PlanDetail; review: PlanReview }) {
  const [showLow, setShowLow] = useState(false);
  const revision = detail.plan.confirmedPlanRevisionId;
  const batches = useMemo(() => groupReviewBatches(detail), [detail]);
  const current = batches.find((batch) => batch.state === 'running')
    ?? batches.find((batch) => batch.runs.some((run) => run.planRevisionId === revision));
  const currentComments = detail.comments.filter(
    (comment) => comment.source === 'ai'
      && comment.planRevisionId === revision
      && current?.runs.some((run) => run.id === comment.aiRunId),
  );
  useDisplayClock(!!current && current.state === 'running');
  const now = Date.now();
  const unresolved = currentComments.filter((comment) => comment.state !== 'resolved');
  const counts = unresolved.reduce<Record<string, number>>((totals, comment) => {
    const severity = comment.severity ?? 'low';
    totals[severity] = (totals[severity] ?? 0) + 1;
    return totals;
  }, {});
  const sorted = [...unresolved].sort((left, right) =>
    (SEVERITY_ORDER[left.severity ?? 'low'] ?? 2) - (SEVERITY_ORDER[right.severity ?? 'low'] ?? 2));
  const lowCount = counts.low ?? 0;
  const collapseLow = lowCount > REVIEW_LOW_COLLAPSE_THRESHOLD && !showLow;
  const visible = collapseLow
    ? sorted.filter((comment) => (comment.severity ?? 'low') !== 'low')
    : sorted;

  return {
    counts,
    current,
    lowCount,
    now,
    showLow,
    unresolved,
    unavailable: current?.runs.filter((run) => run.state === 'failed').length ?? 0,
    visible: visible as PlanComment[],
    setShowLow,
  };
}
