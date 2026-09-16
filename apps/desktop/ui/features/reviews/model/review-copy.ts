const INTERRUPTED = 'This review was interrupted. Try again.';

export const REVIEW_REASON_COPY: Readonly<Record<string, string>> = {
  review_input_changed: 'Changes updated while the review was prepared. Try again.',
  review_input_too_large: 'These changes are too large for AI review.',
  review_disk_limit: 'Exec needs more disk space to prepare this review.',
  review_base_unavailable: 'The comparison branch is unavailable. Refresh the repository and try again.',
  review_unsafe_symlink: 'These changes contain a file link that cannot be reviewed safely.',
  review_secret_paths_unconfirmed: 'Some of these changes look like credentials. Review the list and try again.',
  review_unsupported_submodule: 'AI review does not yet support changed submodules.',
  review_harness_unavailable: 'This reviewer is unavailable. Choose another reviewer.',
  review_capacity_unavailable: 'This reviewer could not start. Try again.',
  review_session_lost: INTERRUPTED,
  review_timed_out: 'This reviewer took too long. Try again.',
  review_output_invalid: 'This reviewer returned an unreadable result.',
  review_output_too_large: 'This reviewer returned too much feedback.',
  review_input_mismatch: 'The reviewed version did not match. Start a new review.',
  review_usage_unavailable: 'This provider could not run the review with the current usage allowance.',
  review_consent_required: 'Approve sharing this workspace\'s code with the selected provider first.',
  review_stopped: 'Stopped',
  review_interrupted: INTERRUPTED,
};

/** Maps closed native reason codes to safe, actionable copy. */
export function reviewReasonCopy(reasonCode: string | null | undefined): string {
  if (!reasonCode) return INTERRUPTED;
  return REVIEW_REASON_COPY[reasonCode] ?? INTERRUPTED;
}
