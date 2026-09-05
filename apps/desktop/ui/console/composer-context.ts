/**
 * Context a person attaches to a prompt, shown as chips above the composer.
 *
 * Pasting a review finding into the draft made the finding and the instruction
 * the same editable blob: the words were in the way of typing, easy to mangle,
 * and impossible to tell apart from what the person meant to say. An attachment
 * is a different thing from a sentence, so it looks different - a chip you can
 * see, hover, and remove - and it is assembled into the message only at send.
 *
 * The chip is a label. The `text` is what the agent receives, and it is written
 * to carry every fact needed to act: where, what, why it matters, and the
 * proposed fix, with the reviewer named so the agent can weigh it.
 */
import type { WorkspaceReviewComment } from "../shared/ipc.js";
import type { WorkspaceReviewFindingGroup } from './review/workspace-review-finding-groups.js';

/**
 * A one-shot "send this now" request from a surface outside the composer.
 *
 * The id is what makes it one-shot: the composer sends a given id exactly once,
 * so a re-render can never repeat a turn. The text is the ask that travels with
 * whatever is attached, and it is carried on the request rather than read from
 * the draft, because the draft state of the commit that raised the request has
 * not been applied yet.
 */
export interface ComposerSubmitRequest {
  id: number;
  text: string;
}

/**
 * A one-shot "this send failed" notice from a surface outside the composer.
 *
 * Speech reaches the harness by its own route, so a spoken task can fail while
 * the composer, which owns the only send-failure surface, knows nothing about
 * it. Shaped like {@link ComposerSubmitRequest} and answered the same way: the
 * id makes it one-shot, so a re-render cannot resurrect an error the person has
 * already dismissed.
 */
export interface ComposerSendFailure {
  id: number;
  message: string;
  /**
   * The exact text that failed to send.
   *
   * Retry resends this rather than the draft, because the words that failed did
   * not come from the draft and a retry must never send something the person
   * did not say. Empty text means there is nothing to resend, and the error is
   * shown without a retry action rather than with one that would do nothing.
   */
  text: string;
}

/** Shown when a failure carries no message a person could act on. */
export const SEND_FAILURE_FALLBACK = 'Try sending it again.';

/**
 * The ask that accompanies a finding sent straight to the agent.
 *
 * The finding itself, its location, and the caveat that a reviewer's opinion is
 * not a verified defect all travel in the attachment, so the instruction only
 * has to say what to do with it.
 */
export const FIX_REVIEW_FINDING_PROMPT = 'Fix the attached review finding.';

export interface ComposerContextItem {
  /** Stable per source item, so attaching the same finding twice is one chip. */
  id: string;
  /** On the chip. Short enough for a 40-character pill. */
  label: string;
  /** The full label on hover, for when the chip had to truncate. */
  detail: string;
  /** What is actually sent, ahead of the person's own words. */
  text: string;
}

function lineSuffix(comment: WorkspaceReviewComment): string {
  if (!comment.startLine) return "";
  return comment.endLine && comment.endLine !== comment.startLine
    ? `:${comment.startLine}-${comment.endLine}`
    : `:${comment.startLine}`;
}

const SEVERITY_WORD: Record<string, string> = { high: "High", med: "Medium", low: "Low" };

/**
 * One review finding as attachable context.
 *
 * Everything the reviewer produced travels: the location with its line range,
 * the severity, the claim, and the body - which reviewers are instructed to
 * write as the problem, an `Impact:` line, and a `Fix:` line. The reviewer's
 * identity is included because advice from a model is advice, not an order, and
 * the agent receiving it is told exactly that.
 */
export function reviewFindingContext(comment: WorkspaceReviewComment): ComposerContextItem {
  const location = comment.path ? `${comment.path}${lineSuffix(comment)}` : null;
  // The chip shows the file, not the path to it: a truncating pill would eat
  // the line numbers, which are the part that says where to look.
  const fileName = comment.path
    ? `${comment.path.slice(comment.path.lastIndexOf("/") + 1)}${lineSuffix(comment)}`
    : null;
  const severity = SEVERITY_WORD[comment.severity] ?? comment.severity;
  const reviewer = [comment.harnessId, comment.modelId].filter(Boolean).join(" ");

  return {
    id: `review:${comment.id}`,
    label: fileName ?? comment.title,
    detail: location ? `${comment.title} - ${location}` : comment.title,
    text: [
      `AI review finding${reviewer ? ` from ${reviewer}` : ""} (${severity} severity)`,
      location ? `Location: ${location}` : "Location: repository-level, no single file",
      `Finding: ${comment.title}`,
      "",
      comment.body,
      "",
      "This is a reviewer's opinion, not a verified defect. Confirm it against the"
      + " current code before changing anything, and say so if it does not hold.",
    ].join("\n"),
  };
}

function groupLineSuffix(finding: WorkspaceReviewFindingGroup): string {
  if (!finding.startLine) return '';
  return finding.endLine && finding.endLine !== finding.startLine
    ? `:${finding.startLine}-${finding.endLine}`
    : `:${finding.startLine}`;
}

/**
 * One displayed consensus finding as context.
 *
 * The attachment remains one chip, but contains every intact attributed report
 * so the receiving agent can compare the corroborating evidence before it
 * decides whether a code change is warranted.
 */
export function reviewFindingGroupContext(finding: WorkspaceReviewFindingGroup): ComposerContextItem {
  if (finding.reports.length === 1) return reviewFindingContext(finding.representative);

  const suffix = groupLineSuffix(finding);
  const location = finding.path ? `${finding.path}${suffix}` : null;
  const fileName = finding.path
    ? `${finding.path.slice(finding.path.lastIndexOf('/') + 1)}${suffix}`
    : null;
  const severity = SEVERITY_WORD[finding.severity] ?? finding.severity;
  const reports = finding.reports.map((report) => {
    const reviewer = [report.harnessId, report.modelId].filter(Boolean).join(' ');
    const reportSeverity = SEVERITY_WORD[report.severity] ?? report.severity;
    return [
      `${reviewer || 'Reviewer'} (${reportSeverity} severity)`,
      `Finding: ${report.title}`,
      '',
      report.body,
    ].join('\n');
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

/** The message a submit actually carries: attachments first, then the ask. */
export function withContext(items: readonly ComposerContextItem[], typed: string): string {
  if (items.length === 0) return typed;
  const attached = items.map((item) => item.text).join("\n\n---\n\n");
  return typed ? `${attached}\n\n---\n\n${typed}` : attached;
}
