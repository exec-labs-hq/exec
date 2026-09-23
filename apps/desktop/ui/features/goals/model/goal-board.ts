export type GoalLane = 'scheduled' | 'running' | 'needs_you' | 'done';
export type GoalOrigin = 'chat' | 'plan' | 'schedule';
export type GoalPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';
export type RunPhase = 'planning' | 'preparing' | 'running' | 'needs_human' | 'review' | 'settled';
export type RunOutcome = 'succeeded' | 'failed' | 'stopped' | 'time_limit_exceeded';

export interface GoalBoardGoal {
  id: string;
  userId: string;
  organizationId: string;
  repositoryId: string;
  slug: string;
  key: string;
  title: string;
  objective: string;
  origin: GoalOrigin;
  planId: string | null;
  priority: GoalPriority;
  version: number;
  createdAtMs: number;
  updatedAtMs: number;
  archivedAtMs: number | null;
}

export interface GoalBoardRun {
  id: string;
  goalId: string;
  threadId: string;
  attemptNo: number;
  reseatCount: number;
  phase: RunPhase;
  outcome: RunOutcome | null;
  briefSnapshot: string;
}

/**
 * The cloud team projection deliberately has no thread, parent, worker, or
 * journal references. Keeping it structurally distinct prevents a remote card
 * from accidentally entering a local action path.
 */
export interface TeamGoalBoardRun {
  id: string;
  goalId: string;
  attemptNo: number;
  phase: RunPhase;
  progressSummary: string | null;
  outcome: RunOutcome | null;
}

export interface TeamGoalBoardPlan {
  id: string;
  title: string;
}

interface GoalBoardItemBase {
  goal: GoalBoardGoal;
  lane: GoalLane;
  repository: { name: string; branch: string | null } | null;
  schedule: { cadenceLabel: string } | null;
  harnessId?: string | null;
}

export interface LocalGoalBoardItem extends GoalBoardItemBase {
  /** Omitted on existing local fixtures for mechanical compatibility. */
  isLocal?: true;
  latestRun: GoalBoardRun | null;
  localWorkers: { working: number; queued: number } | null;
}

export interface TeamGoalBoardItem extends GoalBoardItemBase {
  isLocal: false;
  latestRun: TeamGoalBoardRun | null;
  ownerDisplayName: string;
  plan: TeamGoalBoardPlan | null;
  localWorkers?: never;
}

/** Existing local board shape, kept as the public default for local callers. */
export type GoalBoardItem = LocalGoalBoardItem;

/** The renderer can display either a local card or the narrow team projection. */
export type DisplayGoalBoardItem = LocalGoalBoardItem | TeamGoalBoardItem;

export interface GoalBoardPage {
  items: DisplayGoalBoardItem[];
  nextCursor: string | null;
}

export interface GoalBoardColumn {
  id: GoalLane;
  title: string;
  empty: string;
}

export const GOAL_BOARD_COLUMNS: readonly GoalBoardColumn[] = [
  { id: 'scheduled', title: 'Scheduled', empty: 'Nothing scheduled.' },
  { id: 'running', title: 'Running', empty: 'Nothing running.' },
  { id: 'needs_you', title: 'Needs you', empty: 'Nothing needs you.' },
  { id: 'done', title: 'Completed', empty: 'Nothing completed yet.' },
];

export const GOAL_BOARD_COLUMN_WIDTH = 316;

export function normalizeLane(raw: string): GoalLane {
  if (raw === 'planning') return 'scheduled';
  if (raw === 'review') return 'needs_you';
  if (raw === 'scheduled' || raw === 'running' || raw === 'needs_you' || raw === 'done') return raw;
  return 'scheduled';
}

export function groupGoalsForBoard(items: readonly DisplayGoalBoardItem[]): Record<GoalLane, DisplayGoalBoardItem[]> {
  const grouped: Record<GoalLane, DisplayGoalBoardItem[]> = {
    scheduled: [], running: [], needs_you: [], done: [],
  };
  for (const item of items) {
    const laneKey = normalizeLane(item.lane);
    grouped[laneKey].push({ ...item, lane: laneKey });
  }
  for (const rows of Object.values(grouped)) {
    rows.sort((left, right) => right.goal.updatedAtMs - left.goal.updatedAtMs || right.goal.id.localeCompare(left.goal.id));
  }
  return grouped;
}

export function decodeGoalBoardPage(value: unknown): GoalBoardPage {
  const page = record(value, 'Goal board response');
  if (!Array.isArray(page.items)) throw new Error('Goal board response has no items.');
  return {
    items: page.items.map(decodeItem),
    nextCursor: nullableString(page.nextCursor, 'nextCursor'),
  };
}

function decodeItem(value: unknown): LocalGoalBoardItem {
  const item = record(value, 'Goal board item');
  return {
    goal: decodeGoal(item.goal),
    latestRun: item.latestRun === null || item.latestRun === undefined ? null : decodeRun(item.latestRun),
    lane: normalizeLane(stringValue(item.lane, 'lane')),
    repository: decodeRepository(item.repository),
    schedule: decodeSchedule(item.schedule),
    localWorkers: decodeWorkers(item.localWorkers),
    harnessId: nullableString(item.harnessId, 'harnessId'),
  };
}

function decodeGoal(value: unknown): GoalBoardGoal {
  const goal = record(value, 'Goal');
  return {
    id: stringValue(goal.id, 'goal.id'),
    userId: stringValue(goal.userId, 'goal.userId'),
    organizationId: stringValue(goal.organizationId, 'goal.organizationId'),
    repositoryId: stringValue(goal.repositoryId, 'goal.repositoryId'),
    slug: stringValue(goal.slug, 'goal.slug'),
    key: stringValue(goal.key, 'goal.key'),
    title: stringValue(goal.title, 'goal.title'),
    objective: stringValue(goal.objective, 'goal.objective'),
    origin: enumValue(goal.origin, ['chat', 'plan', 'schedule'], 'goal.origin'),
    planId: nullableString(goal.planId, 'goal.planId'),
    priority: enumValue(goal.priority, ['none', 'low', 'medium', 'high', 'urgent'], 'goal.priority'),
    version: numberValue(goal.version, 'goal.version'),
    createdAtMs: numberValue(goal.createdAtMs, 'goal.createdAtMs'),
    updatedAtMs: numberValue(goal.updatedAtMs, 'goal.updatedAtMs'),
    archivedAtMs: nullableNumber(goal.archivedAtMs, 'goal.archivedAtMs'),
  };
}

function decodeRun(value: unknown): GoalBoardRun {
  const run = record(value, 'Run');
  return {
    id: stringValue(run.id, 'run.id'),
    goalId: stringValue(run.goalId, 'run.goalId'),
    threadId: stringValue(run.threadId, 'run.threadId'),
    attemptNo: numberValue(run.attemptNo, 'run.attemptNo'),
    reseatCount: nonNegativeNumberValue(run.reseatCount, 'run.reseatCount'),
    phase: enumValue(run.phase, ['planning', 'preparing', 'running', 'needs_human', 'review', 'settled'], 'run.phase'),
    outcome: nullableEnum(run.outcome, ['succeeded', 'failed', 'stopped', 'time_limit_exceeded'], 'run.outcome'),
    briefSnapshot: stringValue(run.briefSnapshot, 'run.briefSnapshot'),
  };
}

function decodeRepository(value: unknown): GoalBoardItem['repository'] {
  if (value === null || value === undefined) return null;
  const repository = record(value, 'repository');
  return { name: stringValue(repository.name, 'repository.name'), branch: nullableString(repository.branch, 'repository.branch') };
}

function decodeSchedule(value: unknown): GoalBoardItem['schedule'] {
  if (value === null || value === undefined) return null;
  const schedule = record(value, 'schedule');
  return { cadenceLabel: stringValue(schedule.cadenceLabel, 'schedule.cadenceLabel') };
}

function decodeWorkers(value: unknown): GoalBoardItem['localWorkers'] {
  if (value === null || value === undefined) return null;
  const workers = record(value, 'localWorkers');
  return { working: numberValue(workers.working, 'localWorkers.working'), queued: numberValue(workers.queued, 'localWorkers.queued') };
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
