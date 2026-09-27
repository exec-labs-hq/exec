import type { CodingHarnessUsageCoverage } from './contracts.js';
import type { UsageSourceStatus } from './view.js';

export function usageCoverage(coverage: CodingHarnessUsageCoverage): UsageSourceStatus {
  const state = coverage.state === 'ready' || coverage.state === 'no_recent_activity'
    ? 'complete'
    : coverage.state === 'partial' || coverage.state === 'limited' || coverage.state === 'timed_out'
      ? 'partial'
      : 'unavailable';
  return {
    id: coverage.integrationId,
    harness: coverage.displayName,
    state,
    description: usageCoverageCopy(coverage.state),
  };
}

function usageCoverageCopy(state: CodingHarnessUsageCoverage['state']): string {
  switch (state) {
    case 'ready':
      return 'Activity found.';
    case 'no_local_history':
      return 'No activity found.';
    case 'no_recent_activity':
      return 'Older activity may be outside this period.';
    case 'no_matching_project':
      return 'No activity for this project.';
    case 'unsupported_history':
      return 'Historical usage is not available for this agent yet.';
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
  }
}
