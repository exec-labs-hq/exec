/**
 * Starting one workspace review, from wherever the action is pressed.
 *
 * The Review control lives in the Changes toolbar, but the panel below it can
 * also start a review, and a native consent refusal retries one. All three go
 * through here so approval can never be recorded by one path and skipped by
 * another.
 *
 * Pressing Review on a provider a person chose themselves *is* the approval, so
 * there is no separate sheet. Disclosure is still a durable native fact, and it
 * is recorded before anything is captured: continuing on an approval that was
 * not stored would walk into a refusal nobody could explain. Approvals remain
 * revocable under Manage provider approvals.
 */
import type { WorkspaceReview } from "./useWorkspaceReview.js";

export interface StartReviewOptions {
  /** Set only by the per-batch secret-path confirmation. Never remembered. */
  secretsAcknowledged?: boolean;
}

/** True when a review can be admitted right now. */
export function canStartReview(review: WorkspaceReview, changedPathCount: number): boolean {
  return changedPathCount > 0 && review.isValid && !review.isSubmitting && !review.isPreparing;
}

export function startWorkspaceReview(
  review: WorkspaceReview,
  options?: StartReviewOptions,
): void {
  const missing = review.choices.filter(
    (choice) => choice.harnessId && !review.preferences.hasConsent(choice.harnessId),
  );
  if (missing.length === 0) {
    review.submit(options);
    return;
  }
  // Durable first, and in one pass. A grant that fails still proceeds: native
  // owns admission, and its refusal is the authority that gets answered next.
  void Promise.all(missing.map((choice) => review.preferences.grantConsent(choice.harnessId)))
    .then(
      () => review.submit(options),
      () => review.submit(options),
    );
}
