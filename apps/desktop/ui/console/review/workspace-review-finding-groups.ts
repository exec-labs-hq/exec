/**
 * Presentation-only consensus groups for one workspace review batch.
 *
 * A reviewer report is never discarded or rewritten. This module only decides
 * when reports are close enough to present as one finding, then keeps every
 * original report available on that finding. The deliberately conservative
 * match needs a shared file, overlapping complete line ranges, and similar
 * meaningful words in both title and body.
 */
import type { WorkspaceReviewComment } from '../../shared/ipc.js';
import { SEVERITY_ORDER } from './ReviewProgress.js';

export interface WorkspaceReviewFindingGroup {
  /** Stable for the same reports regardless of their display order. */
  id: string;
  /** The intact reports that corroborate this one displayed finding. */
  reports: WorkspaceReviewComment[];
  /** The first report in the store's stable order opens the captured source. */
  representative: WorkspaceReviewComment;
  path: string | null;
  startLine: number | null;
  endLine: number | null;
  /** The highest severity assigned by any corroborating reviewer. */
  severity: WorkspaceReviewComment['severity'];
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'could', 'for',
  'from', 'has', 'have', 'in', 'is', 'it', 'may', 'of', 'on', 'or', 'that',
  'the', 'this', 'to', 'was', 'when', 'while', 'will', 'with', 'would',
]);

function meaningfulWords(value: string): Set<string> {
  return new Set(
    value
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, ' ')
      .split(' ')
      .filter((word) => word.length > 1 && !STOP_WORDS.has(word)),
  );
}

function sharedWordCount(left: Set<string>, right: Set<string>): number {
  let matches = 0;
  for (const word of left) if (right.has(word)) matches += 1;
  return matches;
}

function wordSimilarity(left: string, right: string): { shared: number; score: number } {
  const leftWords = meaningfulWords(left);
  const rightWords = meaningfulWords(right);
  const shared = sharedWordCount(leftWords, rightWords);
  const union = new Set([...leftWords, ...rightWords]).size;
  return { shared, score: union === 0 ? 0 : shared / union };
}

function hasCompleteRange(comment: WorkspaceReviewComment): comment is WorkspaceReviewComment & {
  path: string;
  startLine: number;
  endLine: number;
} {
  const { startLine, endLine } = comment;
  return !!comment.path
    && typeof startLine === 'number'
    && typeof endLine === 'number'
    && Number.isInteger(startLine)
    && Number.isInteger(endLine)
    && startLine > 0
    && endLine >= startLine;
}

function rangesOverlap(left: WorkspaceReviewComment, right: WorkspaceReviewComment): boolean {
  return hasCompleteRange(left)
    && hasCompleteRange(right)
    && left.path === right.path
    && left.startLine <= right.endLine
    && right.startLine <= left.endLine;
}

function reportsDescribeTheSameFinding(left: WorkspaceReviewComment, right: WorkspaceReviewComment): boolean {
  if (!rangesOverlap(left, right)) return false;
  const title = wordSimilarity(left.title, right.title);
  const body = wordSimilarity(left.body, right.body);
  // Both fields must independently agree. These thresholds intentionally leave
  // near misses separate - hiding a distinct issue is worse than two cards.
  return title.shared >= 2
    && title.score >= 0.5
    && body.shared >= 3
    && body.score >= 0.32;
}

function highestSeverity(reports: readonly WorkspaceReviewComment[]): WorkspaceReviewComment['severity'] {
  return reports.reduce(
    (highest, report) => ((SEVERITY_ORDER[report.severity] ?? Number.MAX_SAFE_INTEGER)
      < (SEVERITY_ORDER[highest] ?? Number.MAX_SAFE_INTEGER)
      ? report.severity
      : highest),
    reports[0]!.severity,
  );
}

function makeGroup(reports: WorkspaceReviewComment[]): WorkspaceReviewFindingGroup {
  const anchored = reports.filter(hasCompleteRange);
  return {
    id: `review-group:${reports.map((report) => report.id).sort().join('|')}`,
    reports,
    representative: reports[0]!,
    path: anchored[0]?.path ?? null,
    startLine: anchored.length > 0 ? Math.min(...anchored.map((report) => report.startLine)) : null,
    endLine: anchored.length > 0 ? Math.max(...anchored.map((report) => report.endLine)) : null,
    severity: highestSeverity(reports),
  };
}

/**
 * Group only the supplied batch. The calling store already supplies a stable
 * severity and reviewer order, which we preserve inside each consensus card.
 */
export function groupWorkspaceReviewFindings(
  comments: readonly WorkspaceReviewComment[],
): WorkspaceReviewFindingGroup[] {
  const groups: WorkspaceReviewComment[][] = [];
  for (const comment of comments) {
    // Every report in a consensus card must independently agree with the new
    // one. This avoids a loose A-B-C chain concealing two related-but-distinct
    // concerns in a single card.
    const group = groups.find((candidate) =>
      candidate.every((report) => reportsDescribeTheSameFinding(report, comment)));
    if (group) group.push(comment);
    else groups.push([comment]);
  }
  return groups.map(makeGroup);
}
