import type {
  WorkspaceReviewComment,
  WorkspaceReviewFindingGroup,
} from '../../../entities/workspace/model/review.js';
import { SEVERITY_ORDER } from '../components/ReviewProgress.js';

export type { WorkspaceReviewFindingGroup } from '../../../entities/workspace/model/review.js';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'could', 'for',
  'from', 'has', 'have', 'in', 'is', 'it', 'may', 'of', 'on', 'or', 'that',
  'the', 'this', 'to', 'was', 'when', 'while', 'will', 'with', 'would',
]);

function meaningfulWords(value: string): Set<string> {
  return new Set(value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9_]+/g, ' ').split(' ')
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word)));
}

function wordSimilarity(left: string, right: string): { shared: number; score: number } {
  const leftWords = meaningfulWords(left);
  const rightWords = meaningfulWords(right);
  let shared = 0;
  for (const word of leftWords) if (rightWords.has(word)) shared += 1;
  const union = new Set([...leftWords, ...rightWords]).size;
  return { shared, score: union === 0 ? 0 : shared / union };
}

function hasCompleteRange(comment: WorkspaceReviewComment): comment is WorkspaceReviewComment & {
  path: string;
  startLine: number;
  endLine: number;
} {
  const { startLine, endLine } = comment;
  return !!comment.path && typeof startLine === 'number' && typeof endLine === 'number'
    && Number.isInteger(startLine) && Number.isInteger(endLine) && startLine > 0 && endLine >= startLine;
}

function reportsDescribeTheSameFinding(left: WorkspaceReviewComment, right: WorkspaceReviewComment): boolean {
  if (!hasCompleteRange(left) || !hasCompleteRange(right) || left.path !== right.path
    || left.startLine > right.endLine || right.startLine > left.endLine) return false;
  const title = wordSimilarity(left.title, right.title);
  const body = wordSimilarity(left.body, right.body);
  return title.shared >= 2 && title.score >= 0.5 && body.shared >= 3 && body.score >= 0.32;
}

function makeGroup(reports: WorkspaceReviewComment[]): WorkspaceReviewFindingGroup {
  const anchored = reports.filter(hasCompleteRange);
  const severity = reports.reduce((highest, report) =>
    (SEVERITY_ORDER[report.severity] ?? Number.MAX_SAFE_INTEGER)
      < (SEVERITY_ORDER[highest] ?? Number.MAX_SAFE_INTEGER) ? report.severity : highest,
  reports[0]!.severity);
  return {
    id: `review-group:${reports.map((report) => report.id).sort().join('|')}`,
    reports,
    representative: reports[0]!,
    path: anchored[0]?.path ?? null,
    startLine: anchored.length > 0 ? Math.min(...anchored.map((report) => report.startLine)) : null,
    endLine: anchored.length > 0 ? Math.max(...anchored.map((report) => report.endLine)) : null,
    severity,
  };
}

/** Groups only one stable batch while preserving every original reviewer report. */
export function groupWorkspaceReviewFindings(
  comments: readonly WorkspaceReviewComment[],
): WorkspaceReviewFindingGroup[] {
  const groups: WorkspaceReviewComment[][] = [];
  for (const comment of comments) {
    const group = groups.find((candidate) =>
      candidate.every((report) => reportsDescribeTheSameFinding(report, comment)));
    if (group) group.push(comment);
    else groups.push([comment]);
  }
  return groups.map(makeGroup);
}
