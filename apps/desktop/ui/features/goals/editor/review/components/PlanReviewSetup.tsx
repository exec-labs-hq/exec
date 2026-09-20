import { ReviewerPicker, reviewerCountSentence } from '../../../../reviews/public.js';
import { LoadingIndicator } from '../../../../../components/LoadingIndicator.js';
import type { PlanReview } from '../../hooks/usePlanReview.js';

/** The immutable-review admission controls, hidden while an admitted batch is active. */
export function PlanReviewSetup({
  hasBinding,
  revision,
  review,
}: {
  hasBinding: boolean;
  revision: string | null | undefined;
  review: PlanReview;
}): React.JSX.Element {
  return (
    <div
      aria-hidden={review.isReviewing}
      inert={review.isReviewing}
      className={
        'grid transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized '
        + (review.isReviewing ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100')
      }
    >
      <div className="min-h-0 overflow-hidden">
        <ReviewerPicker
          choices={review.choices}
          agents={review.agents}
          modelsFor={review.modelsFor}
          isDisabled={review.isSubmitting || review.isPreparing}
          onChange={review.setChoice}
          onAdd={review.addChoice}
          onRemove={review.removeChoice}
        />
        <p className="mt-2 type-micro leading-[1.5] text-muted-foreground">
          {!hasBinding
            ? 'Choose Plan with AI to prepare this plan for review.'
            : !revision
              ? 'Confirm this plan before requesting an AI review.'
              : reviewerCountSentence(review.choices.length)}
        </p>
        {review.error && (
          <p role="alert" className="mt-1 type-micro leading-[1.5] text-danger">
            {review.error}
          </p>
        )}
        <button
          type="button"
          disabled={
            !review.isValid || !hasBinding || !revision || review.isSubmitting || review.isPreparing
          }
          onClick={review.submit}
          className="mt-2 h-7 w-full rounded-compact-control bg-primary type-button text-primary-foreground transition-[opacity,transform] duration-(--duration-fast) enabled:hover:opacity-90 enabled:active:scale-[0.99] disabled:bg-muted disabled:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          {review.isPreparing ? <LoadingIndicator label="Preparing review" shade="inherit" /> : 'Review plan'}
        </button>
      </div>
    </div>
  );
}
