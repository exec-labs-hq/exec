import type { JSX } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { AiReviewGlyph, CreatePullRequestGlyph, ReviewGlyph } from '../../../../components/icons/index.js';

export interface WorkspaceChangesActionBarProps {
  isReviewAction: boolean;
  isReviewing: boolean;
  isPreparing: boolean;
  hasLatestReview: boolean;
  reviewPressed: boolean;
  reviewDisabled: boolean;
  onReview: () => void;
}

/** The fixed action bar for both Changes views. It owns no review lifecycle. */
export function WorkspaceChangesActionBar({
  isReviewAction,
  isReviewing,
  isPreparing,
  hasLatestReview,
  reviewPressed,
  reviewDisabled,
  onReview,
}: WorkspaceChangesActionBarProps): JSX.Element {
  const reviewLabel = workspaceReviewActionLabel({
    isReviewAction,
    isReviewing,
    isPreparing,
    hasLatestReview,
  });
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t border-border bg-sidebar px-3 py-2">
      <Button
        label={reviewLabel}
        icon={<Icon icon={isReviewAction ? AiReviewGlyph : ReviewGlyph} size="xsm" color="inherit" />}
        size="sm"
        variant="secondary"
        aria-pressed={reviewPressed}
        isDisabled={reviewDisabled}
        isLoading={isReviewing || isPreparing}
        onClick={onReview}
        className="w-full rounded-compact-control"
      />
      <Button
        label="Create a PR"
        icon={<Icon icon={CreatePullRequestGlyph} size="xsm" color="inherit" />}
        size="sm"
        variant="primary"
        className="w-full rounded-compact-control"
      />
    </div>
  );
}

interface WorkspaceReviewActionLabelOptions {
  isReviewAction: boolean;
  isReviewing: boolean;
  isPreparing: boolean;
  hasLatestReview: boolean;
}

/** The review control's word is always the action it will perform. */
export function workspaceReviewActionLabel({
  isReviewAction,
  isReviewing,
  isPreparing,
  hasLatestReview,
}: WorkspaceReviewActionLabelOptions): string {
  if (!isReviewAction) return 'Review';
  if (isReviewing) return 'Reviewing\u2026';
  if (isPreparing) return 'Preparing\u2026';
  return hasLatestReview ? 'Review again' : 'Run review';
}
