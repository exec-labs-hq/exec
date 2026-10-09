import { formatMemoryAgentName } from './agent-name.js';
import type { MemoryCandidateRecord } from './types.js';

export interface CandidateAssessment {
  /** True when the text is not yet a rule an agent can follow. */
  needsRewrite: boolean;
  /** Plain reasons the text needs a rewrite, in reading order. */
  issues: string[];
  /** Why this suggestion exists, stated from what Exec actually knows. */
  rationale: string;
  /** Present when a broad scope has no justification behind it. */
  scopeNote: string | null;
}

type CandidateFields = Pick<
  MemoryCandidateRecord,
  'origin' | 'title' | 'body' | 'scope_kind' | 'applies_when' | 'writer_harness_id'
>;

function textIssues(candidate: CandidateFields): string[] {
  const issues: string[] = [];
  const title = candidate.title.trim();
  const body = candidate.body.trim();
  if (/^Fix for \S+$/i.test(title) || /^When encountering:/i.test(body)) {
    issues.push('It reads like an error log, not a rule.');
  }
  if (/^User (correction|preference):/i.test(title) || /^Instruction:/i.test(body)) {
    issues.push('It quotes a correction instead of stating a rule.');
  }
  return issues;
}

function rationale(candidate: CandidateFields): string {
  const writer = candidate.writer_harness_id
    ? `Drafted by ${formatMemoryAgentName(candidate.writer_harness_id)}`
    : 'Drafted';
  const situation = candidate.applies_when?.trim().replace(/[.!?]+$/, '');
  const trigger = situation && /^(when|before|after)\b/i.test(situation)
    ? situation
    : `when ${situation}`;
  return situation
    ? `${writer} from a past session, for use ${trigger}.`
    : `${writer} from a past session.`;
}

/** Evaluates a suggested lesson before a person approves it. Never changes it. */
export function assessCandidate(candidate: CandidateFields): CandidateAssessment {
  const issues = textIssues(candidate);
  return {
    needsRewrite: issues.length > 0,
    issues,
    rationale: rationale(candidate),
    scopeNote: candidate.scope_kind === 'user_global'
      ? 'Confirm this applies across projects. Repository paths and project configuration should use Project scope.'
      : null,
  };
}
