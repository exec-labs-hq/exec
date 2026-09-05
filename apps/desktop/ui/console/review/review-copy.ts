/**
 * The one place a review reason code becomes a sentence.
 *
 * The native coordinator settles every refusal with a code from a closed,
 * non-sensitive vocabulary. No provider text, process output, or file path ever
 * reaches a person: it becomes one of these codes first, and the code becomes
 * one of these sentences here.
 *
 * Keeping the map in a single module is what stops the plan rail and the
 * workspace panel from slowly describing the same failure two different ways.
 */

/** Every reason code the coordinator can settle a run or an admission with. */
const INTERRUPTED = "This review was interrupted. Try again.";

export const REVIEW_REASON_COPY: Readonly<Record<string, string>> = {
  review_input_changed: "Changes updated while the review was prepared. Try again.",
  review_input_too_large: "These changes are too large for AI review.",
  review_disk_limit: "Exec needs more disk space to prepare this review.",
  review_base_unavailable:
    "The comparison branch is unavailable. Refresh the repository and try again.",
  review_unsafe_symlink: "These changes contain a file link that cannot be reviewed safely.",
  // Answered by the warning sheet rather than shown as a sentence, but mapped
  // here too so a surface that only reports refusals never shows a raw code.
  review_secret_paths_unconfirmed:
    "Some of these changes look like credentials. Review the list and try again.",
  review_unsupported_submodule: "AI review does not yet support changed submodules.",
  review_harness_unavailable: "This reviewer is unavailable. Choose another reviewer.",
  review_capacity_unavailable: "This reviewer could not start. Try again.",
  review_session_lost: INTERRUPTED,
  review_timed_out: "This reviewer took too long. Try again.",
  review_output_invalid: "This reviewer returned an unreadable result.",
  review_output_too_large: "This reviewer returned too much feedback.",
  review_input_mismatch: "The reviewed version did not match. Start a new review.",
  review_usage_unavailable:
    "This provider could not run the review with the current usage allowance.",
  // Not a run outcome: native refuses an unapproved provider before anything is
  // captured, and the surface answers by showing the disclosure. It is mapped
  // anyway so no path can ever render the identifier itself.
  review_consent_required:
    "Approve sharing this workspace's code with the selected provider first.",
  review_stopped: "Stopped",
  review_interrupted: INTERRUPTED,
};

/**
 * The sentence for one reason code.
 *
 * An unrecognized code is a coordinator and renderer that have drifted, not
 * something a person can act on, so it falls back to the general interrupted
 * copy rather than showing the raw code. Nothing here ever renders an
 * identifier a person did not choose.
 */
export function reviewReasonCopy(reasonCode: string | null | undefined): string {
  if (!reasonCode) return INTERRUPTED;
  return REVIEW_REASON_COPY[reasonCode] ?? INTERRUPTED;
}
