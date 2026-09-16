import type { PlanComment, PlanReviewRun } from '../../model/contracts.js';
import { buildThreads } from '../comments/model/plan-comments.js';
import { byReviewFindingSeverityThenId, currentReviewFindings } from './current-review-findings.js';
import {
  createPlanCommentNameResolver,
  formatPlanCommentThread,
  GENERATED_PLAN_NOTES_HEADER,
  quotePlanSelection,
  type DisplayName,
} from './plan-notes-format.js';

export { currentReviewFindings } from './current-review-findings.js';
export type { DisplayName } from './plan-notes-format.js';

/** Build the deterministic `notes.md` projection beside a Plan document. */
export function buildPlanNotes(
  planTitle: string,
  comments: PlanComment[],
  displayNameOf: DisplayName,
  review?: {
    runs: readonly PlanReviewRun[];
    confirmedRevisionId: string | null | undefined;
  },
): string {
  const threads = buildThreads(comments);
  const findings = review
    ? currentReviewFindings(comments, review.runs, review.confirmedRevisionId)
      .sort(byReviewFindingSeverityThenId)
    : [];
  if (threads.length === 0 && findings.length === 0) return '';
  const open = threads.filter((thread) => !thread.isResolved);
  const resolved = threads.filter((thread) => thread.isResolved);
  const nameOf = createPlanCommentNameResolver([...open, ...resolved], displayNameOf);
  const lines = [
    GENERATED_PLAN_NOTES_HEADER,
    `# Comments - ${planTitle.trim() || 'Untitled plan'}`,
    '',
    '`plan.md` is the spec. This file is the human conversation about it.',
    'Resolved threads are kept, not removed.',
    '',
  ];
  for (const [title, group] of [['Open', open], ['Resolved', resolved]] as const) {
    if (group.length === 0) continue;
    lines.push(`## ${title}`, '');
    for (const thread of group) lines.push(...formatPlanCommentThread(thread, nameOf));
  }
  if (findings.length > 0) {
    lines.push(
      '## AI review',
      '',
      'Advisory findings from the most recent AI review of the confirmed plan.',
      'They are suggestions, not decisions. A person has not agreed to them.',
      '',
    );
    for (const finding of findings) {
      const severity = finding.severity === 'med' ? 'Medium'
        : finding.severity === 'high' ? 'High' : 'Low';
      lines.push(`### ${severity} - ${finding.anchorSection.trim() || 'Plan'}`, '');
      if (finding.anchorSelection.trim()) lines.push(...quotePlanSelection(finding.anchorSelection), '');
      lines.push(finding.body.trim(), '');
      if (finding.suggestedFix?.trim()) {
        lines.push(`Suggested direction: ${finding.suggestedFix.trim()}`, '');
      }
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
