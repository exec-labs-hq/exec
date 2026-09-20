import { relativeTime, ReviewProgress, severitySummary } from '../../../../reviews/public.js';
import type { PlanComment } from '../../../model/contracts.js';
import { reviewRunViews, type ReviewBatch } from '../model/review-group.js';

/** The current or most recent immutable review submission and its reviewer progress. */
export function PlanReviewProgress({
  batch,
  comments,
  counts,
  isReviewing,
  labelFor,
  now,
  onStop,
  unavailable,
}: {
  batch: ReviewBatch;
  comments: readonly PlanComment[];
  counts: Record<string, number>;
  isReviewing: boolean;
  labelFor: (harnessId: string) => string;
  now: number;
  onStop: () => void;
  unavailable: number;
}): React.JSX.Element {
  const headline = batch.state === 'running'
    ? 'Reviewing the confirmed plan'
    : [
      relativeTime(batch.completedAt, now) ?? 'Reviewed',
      severitySummary(counts) || 'No comments',
      unavailable > 0
        ? `${unavailable} ${unavailable === 1 ? 'reviewer' : 'reviewers'} unavailable`
        : null,
    ].filter(Boolean).join(' · ');

  return (
    <div className={isReviewing ? 'mode-in' : 'mt-3 border-t border-border pt-3'}>
      <ReviewProgress
        runs={reviewRunViews(batch.runs, comments, labelFor)}
        headline={headline}
        onStop={isReviewing ? onStop : undefined}
      />
    </div>
  );
}
