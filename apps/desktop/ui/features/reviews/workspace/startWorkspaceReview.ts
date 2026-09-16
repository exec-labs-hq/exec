import type { WorkspaceReview } from '../model/workspace-review.js';

export function canStartReview(review: WorkspaceReview, changedPathCount: number): boolean {
  return changedPathCount > 0 && review.isValid && !review.isSubmitting && !review.isPreparing;
}

/** Starts a saved-worktree review after recording any selected-provider consent. */
export function startWorkspaceReview(
  review: WorkspaceReview,
  options?: { secretsAcknowledged?: boolean },
): void {
  const missing = review.choices.filter(
    (choice) => choice.harnessId && !review.preferences.hasConsent(choice.harnessId),
  );
  if (missing.length === 0) { review.submit(options); return; }
  void Promise.all(missing.map((choice) => review.preferences.grantConsent(choice.harnessId)))
    .then(() => review.submit(options), () => review.submit(options));
}
