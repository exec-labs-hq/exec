import type { WorkspaceReviewFindingGroup } from '../../../entities/workspace/model/review.js';

export const LOW_COLLAPSE_THRESHOLD = 5;

export function middleTruncate(path: string, budget = 44): string {
  if (path.length <= budget) return path;
  const head = Math.ceil((budget - 1) / 2);
  return `${path.slice(0, head)}…${path.slice(path.length - (budget - 1 - head))}`;
}

export function lineRange(finding: WorkspaceReviewFindingGroup): string | null {
  if (!finding.startLine) return null;
  return finding.endLine && finding.endLine !== finding.startLine
    ? `${finding.startLine}–${finding.endLine}`
    : `${finding.startLine}`;
}
