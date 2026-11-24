export type RunPhase = 'queued' | 'preparing' | 'running' | 'needs_human' | 'settled';
export type RunOutcome = 'succeeded' | 'failed' | 'stopped' | 'time_limit_exceeded';

export interface LoopRun {
  id: string;
  loopId: string;
  pursuitId?: string | null;
  verdict?: string | null;
  waitingOnPerson?: boolean;
  summary?: string | null;
  userId: string;
  organizationId: string;
  repositoryId: string;
  attemptNo: number;
  reseatCount: number;
  trigger: 'chat' | 'schedule' | 'manual';
  threadId: string | null;
  parentConversationId: string | null;
  phase: RunPhase;
  outcome: RunOutcome | null;
  briefSnapshot: string;
  maxRunSeconds: number;
  reportTimestampMs: number;
  scheduledForMs: number | null;
  deadlineAtMs: number | null;
  startedAtMs: number | null;
  endedAtMs: number | null;
  version: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LoopRunPage {
  items: LoopRun[];
  nextCursor: string | null;
}

export function decodeLoopRunPage(value: unknown): LoopRunPage {
  const page = record(value, 'Run page');
  if (!Array.isArray(page.items)) throw new Error('Run page has no items.');
  return { items: page.items.map(decodeRun), nextCursor: nullableString(page.nextCursor, 'runs.nextCursor') };
}

function decodeRun(value: unknown): LoopRun {
  const run = record(value, 'Run');
  if (run.waitingOnPerson !== undefined && typeof run.waitingOnPerson !== 'boolean') {
    throw new Error('run.waitingOnPerson is malformed.');
  }
  return {
    ...(run.waitingOnPerson !== undefined && { waitingOnPerson: run.waitingOnPerson }),
    pursuitId: nullableString(run.pursuitId, 'run.pursuitId'), verdict: nullableString(run.verdict, 'run.verdict'), summary: nullableString(run.verdictSummary, 'run.verdictSummary'),
    id: stringValue(run.id, 'run.id'), loopId: stringValue(run.loopId, 'run.loopId'), userId: stringValue(run.userId, 'run.userId'),
    organizationId: stringValue(run.organizationId, 'run.organizationId'), repositoryId: stringValue(run.repositoryId, 'run.repositoryId'),
    attemptNo: numberValue(run.attemptNo, 'run.attemptNo'), reseatCount: nonNegativeNumberValue(run.reseatCount, 'run.reseatCount'),
    trigger: enumValue(run.trigger, ['chat', 'schedule', 'manual'], 'run.trigger'),
    threadId: nullableString(run.threadId, 'run.threadId'), parentConversationId: nullableString(run.parentConversationId, 'run.parentConversationId'),
    phase: enumValue(run.phase, ['queued', 'preparing', 'running', 'needs_human', 'settled'], 'run.phase'),
    outcome: nullableEnum(run.outcome, ['succeeded', 'failed', 'stopped', 'time_limit_exceeded'], 'run.outcome'),
    briefSnapshot: stringValue(run.briefSnapshot, 'run.briefSnapshot'), maxRunSeconds: numberValue(run.maxRunSeconds, 'run.maxRunSeconds'),
    reportTimestampMs: numberValue(run.reportTimestampMs, 'run.reportTimestampMs'), scheduledForMs: nullableNumber(run.scheduledForMs, 'run.scheduledForMs'),
    deadlineAtMs: nullableNumber(run.deadlineAtMs, 'run.deadlineAtMs'), startedAtMs: nullableNumber(run.startedAtMs, 'run.startedAtMs'),
    endedAtMs: nullableNumber(run.endedAtMs, 'run.endedAtMs'), version: numberValue(run.version, 'run.version'),
    createdAtMs: numberValue(run.createdAtMs, 'run.createdAtMs'), updatedAtMs: numberValue(run.updatedAtMs, 'run.updatedAtMs'),
  };
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${label} is malformed.`);
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} is malformed.`);
  return value;
}

function nullableString(value: unknown, label: string): string | null {
  return value === null || value === undefined ? null : stringValue(value, label);
}

function numberValue(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} is malformed.`);
  return value;
}

function nonNegativeNumberValue(value: unknown, label: string): number {
  const number = numberValue(value, label);
  if (number < 0) throw new Error(`${label} is malformed.`);
  return number;
}

function nullableNumber(value: unknown, label: string): number | null {
  return value === null || value === undefined ? null : numberValue(value, label);
}

function enumValue<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value === 'string' && values.includes(value as T)) return value as T;
  throw new Error(`${label} is malformed.`);
}

function nullableEnum<T extends string>(value: unknown, values: readonly T[], label: string): T | null {
  return value === null || value === undefined ? null : enumValue(value, values, label);
}
