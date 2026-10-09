import type { HarnessFailure } from '../../../../../../../packages/core/src/harness-host/protocol.js';

/** Reviewed recovery copy. Vendor text may contain paths, commands, or secrets. */
export function turnFailureMessage(failure: HarnessFailure): string {
  switch (failure.code) {
    case 'needs_sign_in': return 'Sign in to this coding agent in Agent settings, then try again.';
    case 'not_installed': return 'Install this coding agent in Agent settings, then try again.';
    case 'incompatible_version': return 'Update this coding agent in Agent settings, then try again.';
    case 'timeout': return 'The coding agent took too long to respond. Try again.';
    case 'unsupported_capability': return 'This coding agent cannot complete this request. Choose another agent.';
    default: return "The agent couldn't finish. Try again.";
  }
}
