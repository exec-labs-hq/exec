import type { LoopSchedule, LoopState, LoopView } from './model/contracts.js';
import { getPreviewLoops } from './preview.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

export interface GoalScheduleDefinitionInput {
  repositoryId: string;
  title: string;
  objective: string;
  schedule: LoopSchedule;
  maxRunSeconds: number;
}

export async function goalScheduleList(): Promise<LoopView[]> {
  if (isBrowserPreview) return getPreviewLoops();
  const value = await invokeFinite<unknown>('goal_schedule_list', {});
  if (!Array.isArray(value)) throw new Error('Goal schedule list is invalid.');
  return value.map(decodeScheduleDefinition);
}

export const goalScheduleCreate = (definition: GoalScheduleDefinitionInput): Promise<void> =>
  invokeFinite('goal_set_schedule', {
    action: 'create',
    repository_id: definition.repositoryId,
    title: definition.title,
    objective: definition.objective,
    schedule: definition.schedule,
    max_run_seconds: definition.maxRunSeconds,
  });

export const goalScheduleUpdate = (
  goalId: string,
  expectedVersion: number,
  definition: GoalScheduleDefinitionInput,
  state: LoopState,
): Promise<void> =>
  invokeFinite('goal_set_schedule', {
    action: 'update',
    goal_id: goalId,
    expected_version: expectedVersion,
    title: definition.title,
    objective: definition.objective,
    schedule: definition.schedule,
    state,
    max_run_seconds: definition.maxRunSeconds,
  });

export const goalScheduleArchive = (goalId: string, expectedVersion: number): Promise<void> =>
  invokeFinite('goal_archive', { goal_id: goalId, expected_version: expectedVersion });

function decodeScheduleDefinition(value: unknown): LoopView {
  const definition = record(value, 'Goal schedule definition');
  return {
    id: stringValue(definition.goalId, 'goalId'),
    projectId: stringValue(definition.repositoryId, 'repositoryId'),
    projectName: stringValue(definition.repositoryName, 'repositoryName'),
    name: stringValue(definition.title, 'title'),
    objective: stringValue(definition.objective, 'objective'),
    state: enumValue(definition.state, ['enabled', 'paused'], 'state'),
    schedule: decodeSchedule(definition.schedule),
    maxRunSeconds: positiveNumber(definition.maxRunSeconds, 'maxRunSeconds'),
    nextDueAtMs: nullableNumber(definition.nextDueAtMs, 'nextDueAtMs'),
    version: positiveNumber(definition.version, 'version'),
  };
}

function decodeSchedule(value: unknown): LoopSchedule {
  const schedule = record(value, 'schedule');
  return {
    localTime: stringValue(schedule.localTime, 'schedule.localTime'),
    weekdays: positiveNumber(schedule.weekdays, 'schedule.weekdays'),
    timezone: stringValue(schedule.timezone, 'schedule.timezone'),
  };
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} is invalid.`);
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`${name} is invalid.`);
  return value;
}

function positiveNumber(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} is invalid.`);
  }
  return value;
}

function nullableNumber(value: unknown, name: string): number | null {
  if (value === null) return null;
  return positiveNumber(value, name);
}

function enumValue<T extends string>(value: unknown, values: readonly T[], name: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) throw new Error(`${name} is invalid.`);
  return value as T;
}
