import type { IntegrationCoverageState } from '../../../entities/agent-session/model/contracts.js';

/**
 * Safe, product-facing explanations for enabled-agent coverage.
 *
 * Native deliberately returns only a closed state, never a source path or
 * provider error. Keeping its copy here lets Agent Sessions and Usage explain
 * the same evidence without separate provider-specific UI maps.
 */
export function coverageCopy(
  state: IntegrationCoverageState,
  surface: 'sessions' | 'usage',
): string {
  switch (state) {
    case 'ready':
      return 'Activity found.';
    case 'no_local_history':
      return 'No activity found.';
    case 'no_recent_activity':
      return 'No activity in this period.';
    case 'no_matching_project':
      return 'No activity for this project.';
    case 'unsupported_history':
      return surface === 'usage'
        ? 'Historical usage is not available for this agent yet.'
        : 'History is not available for this agent yet.';
    case 'unsupported_version':
      return "This agent's saved history is not supported.";
    case 'permission_needed':
      return 'Access is needed to read activity.';
    case 'partial':
    case 'limited':
    case 'timed_out':
      return 'Some activity may be missing.';
    case 'unavailable':
      return "Couldn't update this agent's activity.";
    default: {
      const unexpected: never = state;
      return unexpected;
    }
  }
}
