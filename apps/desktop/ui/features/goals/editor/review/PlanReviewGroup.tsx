import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import type { PlanDetail } from '../../model/contracts.js';
import type { PlanReview } from '../hooks/usePlanReview.js';
import { PlanReviewFindingRow } from './components/PlanReviewFindingRow.js';
import { PlanReviewProgress } from './components/PlanReviewProgress.js';
import { PlanReviewSetup } from './components/PlanReviewSetup.js';
import { usePlanReviewGroupState } from './hooks/usePlanReviewGroupState.js';
import { REVIEW_LOW_COLLAPSE_THRESHOLD } from './model/review-group.js';

/** Keeps review admission, progress, and immutable findings together in the Plan inspector. */
export function PlanReviewGroup({
  detail,
  review,
  hasBinding,
  canDraft,
  onDraftFix,
  onDraftPlanUpdates,
}: {
  detail: PlanDetail;
  review: PlanReview;
  hasBinding: boolean;
  canDraft: boolean;
  onDraftFix: (commentId: string) => void;
  onDraftPlanUpdates: () => void;
}): React.JSX.Element {
  const state = usePlanReviewGroupState({ detail, review });
  const revision = detail.plan.confirmedPlanRevisionId;
  const labelFor = (harnessId: string): string =>
    review.agents.find((agent) => agent.harnessId === harnessId)?.displayName ?? harnessId;

  return (
    <div className="min-w-0">
      <PlanReviewSetup hasBinding={hasBinding} revision={revision} review={review} />
      {state.current && (
        <PlanReviewProgress
          batch={state.current}
          comments={detail.comments}
          counts={state.counts}
          isReviewing={review.isReviewing}
          labelFor={labelFor}
          now={state.now}
          onStop={review.stop}
          unavailable={state.unavailable}
        />
      )}
      {state.visible.length > 0 && (
        <div className="mt-3 flex flex-col border-t border-border pt-2">
          {state.visible.map((comment) => (
            <PlanReviewFindingRow
              key={comment.id}
              comment={comment}
              canDraft={canDraft}
              onDraftFix={() => onDraftFix(comment.id)}
            />
          ))}
          {state.lowCount > REVIEW_LOW_COLLAPSE_THRESHOLD && (
            <button
              type="button"
              aria-expanded={state.showLow}
              onClick={() => state.setShowLow((open) => !open)}
              className="mt-1 flex h-6 items-center gap-1 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <Icon icon={state.showLow ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
              <span>Low ({state.lowCount})</span>
            </button>
          )}
        </div>
      )}
      {state.unresolved.length > 0 && (
        <div className="mt-3 border-t border-border pt-3">
          <button
            type="button"
            disabled={!canDraft}
            onClick={onDraftPlanUpdates}
            className="h-7 w-full rounded-compact-control border border-border type-button text-foreground transition-colors duration-(--duration-fast) enabled:hover:bg-muted disabled:text-muted-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            Draft plan updates
          </button>
        </div>
      )}
    </div>
  );
}
