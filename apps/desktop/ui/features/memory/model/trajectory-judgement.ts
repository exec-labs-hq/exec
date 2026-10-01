export type ScoreBand = 'Low' | 'Medium' | 'High';

export interface TrajectoryJudgement {
  outcome?: string;
  outcomeConfidence?: number;
  reusable?: number;
  evidence?: number;
  gateReason?: unknown;
  passedGate?: boolean;
}

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as JsonRecord)
        : null;
    } catch {
      return null;
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function probability(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function triageRecord(root: JsonRecord): JsonRecord {
  const envelope = record(root.triage);
  return record(envelope?.triage) ?? envelope ?? root;
}

function outcomeValue(value: unknown): { name?: string; confidence?: number } {
  const object = record(value);
  return object
    ? { name: text(object.top), confidence: probability(object.p) }
    : { name: text(value) };
}

function outcomeConfidence(root: JsonRecord, envelope: JsonRecord | null, direct?: number): number | undefined {
  if (direct !== undefined) return direct;
  const answers = record(envelope?.answers);
  const values = record(answers?.answers);
  return probability(record(values?.outcome)?.confidence);
}

export function parseTrajectoryJudgement(value: unknown): TrajectoryJudgement | null {
  const root = record(value);
  if (!root) return null;
  const envelope = record(root.triage);
  const triage = triageRecord(root);
  const outcome = outcomeValue(triage.outcome);
  const reusable = probability(triage.reusable);
  const evidence = probability(triage.evidence);
  const gateReason = root.gate_reason ?? triage.gate_reason;
  const passedGate = typeof root.passed_gate === 'boolean'
    ? root.passed_gate
    : gateReason === undefined && (outcome.name !== undefined || reusable !== undefined || evidence !== undefined);
  if (outcome.name === undefined && reusable === undefined && evidence === undefined && gateReason === undefined) {
    return null;
  }
  return {
    outcome: outcome.name,
    outcomeConfidence: outcomeConfidence(root, envelope, outcome.confidence),
    reusable,
    evidence,
    gateReason,
    passedGate,
  };
}

export function scoreBand(score: number | null | undefined): ScoreBand | null {
  if (score === null || score === undefined) return null;
  if (score < 0.4) return 'Low';
  return score > 0.7 ? 'High' : 'Medium';
}

export function outcomeLabel(outcome: string | null | undefined): string | null {
  const labels: Record<string, string> = {
    succeeded: 'Succeeded', success: 'Succeeded', partial: 'Partial', failed: 'Failed',
    failure: 'Failed', abandoned: 'Abandoned', cancelled: 'Cancelled', canceled: 'Cancelled',
  };
  return outcome ? labels[outcome.toLowerCase()] ?? null : null;
}

export function gateReasonCopy(reason: unknown): string | null {
  const code = typeof reason === 'string'
    ? reason
    : text(record(reason)?.kind) ?? text(record(reason)?.gate_reason);
  if (!code) return null;
  const normalized = code.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).toLowerCase();
  if (normalized.includes('task_not_succeeded')) return "The task didn't finish.";
  if (normalized.includes('sensitive')) return 'Skipped: may contain private details.';
  if (normalized.includes('too_small')) return 'Event count less than 6.';
  if (normalized.includes('no_user_message')) return 'No user message found.';
  if (normalized.includes('not_enough_visible_events')) return 'Less than 3 visible events.';
  if (normalized.includes('insufficient_signal')) return 'Insufficient signal points.';
  if (normalized.includes('reuse') || normalized.includes('evidence') || normalized.includes('not_answered')) {
    return 'Not enough to back a lesson.';
  }
  return 'Nothing reusable here.';
}

export function skippedReasonTooltip(reason: unknown): string {
  const code = typeof reason === 'string'
    ? reason
    : text(record(reason)?.kind) ?? text(record(reason)?.gate_reason);
  if (!code) return 'Skipped: does not meet criteria for memory curation';
  const normalized = code.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).toLowerCase();
  if (normalized === 'too_small') return 'Event count less than 6';
  if (normalized === 'no_user_message') return 'No user message found';
  if (normalized === 'not_enough_visible_events') return 'Less than 3 visible events';
  if (normalized === 'insufficient_signal') return 'Insufficient signal points';
  if (normalized.includes('task_not_succeeded')) return 'Task did not finish successfully';
  if (normalized.includes('sensitive')) return 'Skipped: contains private details';
  if (normalized.includes('reuse') || normalized.includes('evidence')) return 'Not enough reusable content or evidence';
  if (normalized.includes('not_answered')) return 'Incomplete evaluation answers';
  if (normalized.includes('missing_project_scope')) return 'Missing project scope';
  if (normalized.includes('invalid_scope')) return 'Invalid project scope';
  if (normalized.includes('no_writer')) return 'No lesson writer available';
  return 'Skipped: does not meet curation criteria';
}

export function isWorthReviewing(judgement: TrajectoryJudgement | null): boolean {
  return Boolean(judgement?.passedGate && judgement.outcome && judgement.gateReason === undefined);
}
