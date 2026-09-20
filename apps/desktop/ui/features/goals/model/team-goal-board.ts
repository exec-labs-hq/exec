import type {
  GoalBoardPage,
  GoalLane,
  RunOutcome,
  RunPhase,
  TeamGoalBoardItem,
  TeamGoalBoardPlan,
  TeamGoalBoardRun,
} from './goal-board.js';

type RecordValue = Record<string, unknown>;

/** Decode the narrow cloud projection into a card that cannot expose local state. */
export function decodeTeamGoalBoardPage(value: unknown): GoalBoardPage {
  const page = record(value, 'Team goals response');
  if (!Array.isArray(page.goals)) throw new Error('Team goals response has no goals.');
  return {
    items: page.goals.map(decodeGoal),
    nextCursor: nullableString(page.nextCursor, 'nextCursor'),
  };
}

function decodeGoal(value: unknown): TeamGoalBoardItem {
  const goal = record(value, 'Team goal');
  const latestRun = goal.latestRun === null || goal.latestRun === undefined
    ? null
    : decodeRun(goal.latestRun);
  const schedule = goal.schedule === null || goal.schedule === undefined
    ? null
    : decodeSchedule(goal.schedule);
  const plan = goal.plan === null || goal.plan === undefined ? null : decodePlan(goal.plan);
  const phase = latestRun?.phase ?? null;
  return {
    isLocal: false,
    goal: {
      id: stringValue(goal.id, 'goal.id'),
      userId: stringValue(goal.ownerUserId, 'goal.ownerUserId'),
      organizationId: stringValue(goal.organizationId, 'goal.organizationId'),
      repositoryId: stringValue(goal.cloudRepositoryId, 'goal.cloudRepositoryId'),
      slug: stringValue(goal.slug, 'goal.slug'),
      key: stringValue(goal.key, 'goal.key'),
      title: stringValue(goal.title, 'goal.title'),
      objective: stringValue(goal.objective, 'goal.objective'),
      origin: enumValue(goal.origin, ['chat', 'plan', 'schedule'], 'goal.origin'),
      planId: plan?.id ?? null,
      priority: enumValue(goal.priority, ['none', 'low', 'medium', 'high', 'urgent'], 'goal.priority'),
      version: numberValue(goal.version, 'goal.version'),
      createdAtMs: timestampMs(goal.createdAt, 'goal.createdAt'),
      updatedAtMs: timestampMs(goal.updatedAt, 'goal.updatedAt'),
      archivedAtMs: null,
    },
    latestRun,
    lane: laneFor(phase, latestRun?.outcome ?? null),
    repository: { name: stringValue(goal.repositoryName, 'goal.repositoryName'), branch: null },
    schedule,
    ownerDisplayName: stringValue(goal.ownerUserId, 'goal.ownerUserId'),
    plan,
  };
}

function decodeRun(value: unknown): TeamGoalBoardRun {
  const run = record(value, 'Team Goal Run');
  return {
    id: stringValue(run.id, 'run.id'),
    goalId: stringValue(run.goalId, 'run.goalId'),
    attemptNo: numberValue(run.attemptNo, 'run.attemptNo'),
    phase: enumValue(run.phase, ['planning', 'preparing', 'running', 'needs_human', 'review', 'settled'], 'run.phase'),
    progressSummary: nullableString(run.progressSummary, 'run.progressSummary'),
    outcome: nullableEnum(run.outcome, ['succeeded', 'failed', 'stopped', 'time_limit_exceeded'], 'run.outcome'),
  };
}

function decodePlan(value: unknown): TeamGoalBoardPlan {
  const plan = record(value, 'goal.plan');
  return { id: stringValue(plan.id, 'goal.plan.id'), title: stringValue(plan.title, 'goal.plan.title') };
}

function decodeSchedule(value: unknown): { cadenceLabel: string } {
  const schedule = record(value, 'goal.schedule');
  const time = stringValue(schedule.localTime, 'goal.schedule.localTime');
  const timezone = stringValue(schedule.timezone, 'goal.schedule.timezone');
  return { cadenceLabel: `Scheduled ${time} ${timezone}` };
}

function laneFor(phase: RunPhase | null, outcome: RunOutcome | null): GoalLane {
  if (phase === 'needs_human') return 'needs_you';
  if (phase === 'review') return 'review';
  if (phase === 'running' || phase === 'preparing') return 'running';
  if (phase === 'settled') return outcome === 'succeeded' ? 'done' : 'needs_you';
  return 'planning';
}

function record(value: unknown, label: string): RecordValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${label} is malformed.`);
  return value as RecordValue;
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

function timestampMs(value: unknown, label: string): number {
  const parsed = Date.parse(stringValue(value, label));
  if (Number.isNaN(parsed)) throw new Error(`${label} is malformed.`);
  return parsed;
}

function enumValue<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value === 'string' && values.includes(value as T)) return value as T;
  throw new Error(`${label} is malformed.`);
}

function nullableEnum<T extends string>(value: unknown, values: readonly T[], label: string): T | null {
  return value === null || value === undefined ? null : enumValue(value, values, label);
}
