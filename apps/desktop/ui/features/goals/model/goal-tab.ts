import type { GoalBoardGoal, RunOutcome, RunPhase } from './goal-board.js';

export type GoalTabView = 'runs' | 'plan' | 'changes';

export interface GoalTabRun {
  id: string;
  goalId: string;
  userId: string;
  organizationId: string;
  repositoryId: string;
  attemptNo: number;
  reseatCount: number;
  trigger: 'chat' | 'plan' | 'schedule' | 'manual';
  threadId: string;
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

export interface GoalTabRunPage {
  items: GoalTabRun[];
  nextCursor: string | null;
}

export interface GoalTabDetail {
  goal: GoalBoardGoal;
  runs: GoalTabRunPage;
}

export interface GoalTabJournalEntry {
  sequence: number;
  kind: string;
  body: string;
}

export interface GoalTabJournalPage {
  entries: GoalTabJournalEntry[];
  next: string | null;
}

export type GoalTabWorkerLiveness =
  | 'queued'
  | 'starting'
  | 'working'
  | 'needs_parent'
  | 'quiet'
  | 'ready'
  | 'stopped'
  | 'failed';

export interface GoalTabWorker {
  workerId: string;
  execTaskId: string | null;
  roleName: string;
  title: string;
  liveness: GoalTabWorkerLiveness;
  generation: number;
  holdsWriteLease: boolean;
  pendingMail: number;
  queuedForMs: number | null;
  updatedAtMs: number;
  cursor: string;
}

export interface GoalTabWorkerPage {
  workers: GoalTabWorker[];
  cursor: string;
  hasMore: boolean;
}

export function decodeGoalTabDetail(value: unknown): GoalTabDetail {
  const detail = record(value, 'Goal detail');
  return { goal: decodeGoalTabGoal(detail.goal), runs: decodeRunPage(detail.runs) };
}

export function decodeGoalTabRunPage(value: unknown): GoalTabRunPage {
  return decodeRunPage(value);
}

export function decodeGoalTabJournalPage(value: unknown): GoalTabJournalPage {
  const page = record(value, 'Run journal');
  if (!Array.isArray(page.entries)) throw new Error('Run journal has no entries.');
  return {
    entries: page.entries.map((entry) => {
      const item = record(entry, 'Run journal entry');
      return {
        sequence: numberValue(item.sequence, 'journal.sequence'),
        kind: stringValue(item.kind, 'journal.kind'),
        body: stringValue(item.body, 'journal.body'),
      };
    }),
    next: nullableString(page.next, 'journal.next'),
  };
}

export function decodeGoalTabWorkerPage(value: unknown): GoalTabWorkerPage {
  const page = record(value, 'Run workers');
  if (!Array.isArray(page.workers)) throw new Error('Run workers has no rows.');
  return {
    workers: page.workers.map((entry) => {
      const worker = record(entry, 'Run worker');
      return {
        workerId: stringValue(worker.workerId, 'worker.workerId'),
        execTaskId: nullableString(worker.execTaskId, 'worker.execTaskId'),
        roleName: stringValue(worker.roleName, 'worker.roleName'),
        title: stringValue(worker.title, 'worker.title'),
        liveness: enumValue(worker.liveness, ['queued', 'starting', 'working', 'needs_parent', 'quiet', 'ready', 'stopped', 'failed'], 'worker.liveness'),
        generation: numberValue(worker.generation, 'worker.generation'),
        holdsWriteLease: booleanValue(worker.holdsWriteLease, 'worker.holdsWriteLease'),
        pendingMail: numberValue(worker.pendingMail, 'worker.pendingMail'),
        queuedForMs: nullableNumber(worker.queuedForMs, 'worker.queuedForMs'),
        updatedAtMs: numberValue(worker.updatedAtMs, 'worker.updatedAtMs'),
        cursor: stringValue(worker.cursor, 'worker.cursor'),
      };
    }),
    cursor: stringValue(page.cursor, 'workers.cursor'),
    hasMore: booleanValue(page.hasMore, 'workers.hasMore'),
  };
}

function decodeRunPage(value: unknown): GoalTabRunPage {
  const page = record(value, 'Run page');
  if (!Array.isArray(page.items)) throw new Error('Run page has no items.');
  return { items: page.items.map(decodeRun), nextCursor: nullableString(page.nextCursor, 'runs.nextCursor') };
}

export function decodeGoalTabGoal(value: unknown): GoalBoardGoal {
  const goal = record(value, 'Goal');
  return {
    id: stringValue(goal.id, 'goal.id'), userId: stringValue(goal.userId, 'goal.userId'),
    organizationId: stringValue(goal.organizationId, 'goal.organizationId'), repositoryId: stringValue(goal.repositoryId, 'goal.repositoryId'),
    slug: stringValue(goal.slug, 'goal.slug'), key: stringValue(goal.key, 'goal.key'), title: stringValue(goal.title, 'goal.title'),
    objective: stringValue(goal.objective, 'goal.objective'), origin: enumValue(goal.origin, ['chat', 'plan', 'schedule'], 'goal.origin'),
    planId: nullableString(goal.planId, 'goal.planId'), priority: enumValue(goal.priority, ['none', 'low', 'medium', 'high', 'urgent'], 'goal.priority'),
    version: numberValue(goal.version, 'goal.version'), createdAtMs: numberValue(goal.createdAtMs, 'goal.createdAtMs'),
    updatedAtMs: numberValue(goal.updatedAtMs, 'goal.updatedAtMs'), archivedAtMs: nullableNumber(goal.archivedAtMs, 'goal.archivedAtMs'),
  };
}

function decodeRun(value: unknown): GoalTabRun {
  const run = record(value, 'Run');
  return {
    id: stringValue(run.id, 'run.id'), goalId: stringValue(run.goalId, 'run.goalId'), userId: stringValue(run.userId, 'run.userId'),
    organizationId: stringValue(run.organizationId, 'run.organizationId'), repositoryId: stringValue(run.repositoryId, 'run.repositoryId'),
    attemptNo: numberValue(run.attemptNo, 'run.attemptNo'), reseatCount: nonNegativeNumberValue(run.reseatCount, 'run.reseatCount'),
    trigger: enumValue(run.trigger, ['chat', 'plan', 'schedule', 'manual'], 'run.trigger'),
    threadId: stringValue(run.threadId, 'run.threadId'), parentConversationId: nullableString(run.parentConversationId, 'run.parentConversationId'),
    phase: enumValue(run.phase, ['planning', 'preparing', 'running', 'needs_human', 'review', 'settled'], 'run.phase'),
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

function booleanValue(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} is malformed.`);
  return value;
}

function enumValue<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value === 'string' && values.includes(value as T)) return value as T;
  throw new Error(`${label} is malformed.`);
}

function nullableEnum<T extends string>(value: unknown, values: readonly T[], label: string): T | null {
  return value === null || value === undefined ? null : enumValue(value, values, label);
}
