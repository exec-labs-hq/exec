import type {
  WorkspaceReviewComment,
  WorkspaceReviewFindingGroup,
} from '../../../entities/workspace/model/review.js';

/** Structural Composer context owned by review findings, not the Composer UI. */
export interface ReviewFindingContextItem {
  id: string;
  label: string;
  detail: string;
  text: string;
}

function lineSuffix({ startLine, endLine }: Pick<WorkspaceReviewComment, 'startLine' | 'endLine'>): string {
  if (!startLine) return '';
  return endLine && endLine !== startLine ? `:${startLine}-${endLine}` : `:${startLine}`;
}

const SEVERITY_WORD: Record<string, string> = { high: 'High', med: 'Medium', low: 'Low' };

/** Preserves the full provenance and caveat when one review finding is attached. */
export function reviewFindingContext(comment: WorkspaceReviewComment): ReviewFindingContextItem {
  const suffix = lineSuffix(comment);
  const location = comment.path ? `${comment.path}${suffix}` : null;
  const fileName = comment.path ? `${comment.path.slice(comment.path.lastIndexOf('/') + 1)}${suffix}` : null;
  const severity = SEVERITY_WORD[comment.severity] ?? comment.severity;
  const reviewer = [comment.harnessId, comment.modelId].filter(Boolean).join(' ');
  return {
    id: `review:${comment.id}`,
    label: fileName ?? comment.title,
    detail: location ? `${comment.title} - ${location}` : comment.title,
    text: [
      `AI review finding${reviewer ? ` from ${reviewer}` : ''} (${severity} severity)`,
      location ? `Location: ${location}` : 'Location: repository-level, no single file',
      `Finding: ${comment.title}`,
      '',
      comment.body,
      '',
      "This is a reviewer's opinion, not a verified defect. Confirm it against the current code before changing anything, and say so if it does not hold.",
    ].join('\n'),
  };
}

/** Keeps grouped reviewer evidence together as one attachable review context. */
export function reviewFindingGroupContext(finding: WorkspaceReviewFindingGroup): ReviewFindingContextItem {
  if (finding.reports.length === 1) return reviewFindingContext(finding.representative);
  const suffix = lineSuffix(finding);
  const location = finding.path ? `${finding.path}${suffix}` : null;
  const fileName = finding.path ? `${finding.path.slice(finding.path.lastIndexOf('/') + 1)}${suffix}` : null;
  const severity = SEVERITY_WORD[finding.severity] ?? finding.severity;
  const reports = finding.reports.map((report) => {
    const reviewer = [report.harnessId, report.modelId].filter(Boolean).join(' ');
    const reportSeverity = SEVERITY_WORD[report.severity] ?? report.severity;
    return [`${reviewer || 'Reviewer'} (${reportSeverity} severity)`, `Finding: ${report.title}`, '', report.body].join('\n');
  });
  return {
    id: finding.id,
    label: fileName ?? finding.representative.title,
    detail: `${finding.reports.length} reviewers reported: ${finding.representative.title}${location ? ` - ${location}` : ''}`,
    text: [
      `AI review finding reported by ${finding.reports.length} reviewers (${severity} severity)`,
      location ? `Location: ${location}` : 'Location: repository-level, no single file',
      '',
      ...reports.flatMap((report, index) => index === 0 ? [report] : ['', report]),
      '',
      "These are reviewers' opinions, not verified defects. Confirm them against the",
      'current code before changing anything, and say so if they do not hold.',
    ].join('\n'),
  };
}
