import type { PlanComment, PlanDetail } from '../../model/contracts.js';
import { currentReviewFindings } from '../model/plan-notes.js';

/** Build the deterministic, non-precedence prompt for addressing current AI findings. */
export function draftPlanUpdatesFocus(detail: PlanDetail): string {
  const findings = currentReviewFindings(
    detail.comments,
    detail.reviewRuns,
    detail.plan.confirmedPlanRevisionId,
  );
  const orderOf = (comment: PlanComment): number =>
    detail.reviewRuns.find((run) => run.id === comment.aiRunId)?.reviewerOrder ?? 0;
  const rank = (comment: PlanComment): number =>
    comment.severity === 'high' ? 0 : comment.severity === 'med' ? 1 : 2;
  const ordered = [...findings].sort((left, right) =>
    rank(left) - rank(right)
    || orderOf(left) - orderOf(right)
    || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

  if (ordered.length === 0) return 'Address all current AI review comments for this plan.';
  return [
    'Address these AI review comments on the confirmed plan.',
    'No reviewer has precedence. Where two comments conflict, name the disagreement in the plan and leave that region unchanged, unless you can produce and explain a resolution compatible with both.',
    ...ordered.map((finding, index) => [
      `${index + 1}. [${finding.severity ?? 'low'}] ${finding.anchorSection || 'Plan'}`,
      finding.anchorSelection ? `   Selection: ${finding.anchorSelection}` : null,
      `   Comment: ${finding.body}`,
      finding.suggestedFix ? `   Suggested direction: ${finding.suggestedFix}` : null,
    ].filter(Boolean).join('\n')),
  ].join('\n');
}
