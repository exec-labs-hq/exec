import type { LoopSchedule, LoopState, LoopView } from './model/contracts.js';
import { getPreviewLoops } from './preview.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

export interface LoopDefinitionInput {
  repositoryId: string;
  name: string;
  goal: string;
  schedule: LoopSchedule;
  timeLimitSeconds: number;
}

export async function loopList(): Promise<LoopView[]> {
  if (isBrowserPreview) return getPreviewLoops();
  const value = await invokeFinite<unknown>('loop_list', {});
  if (!Array.isArray(value)) throw new Error('Loop list is invalid.');
  return value.map(decodeScheduleDefinition);
}

export const loopCreate = (definition: LoopDefinitionInput): Promise<void> =>
  invokeFinite('loop_save', {
    action: 'create',
    repository_id: definition.repositoryId,
    name: definition.name,
    goal: definition.goal,
    schedule: definition.schedule,
    time_limit_seconds: definition.timeLimitSeconds,
  });

export const loopUpdate = (
  loopId: string,
  expectedVersion: number,
  definition: LoopDefinitionInput,
  state: LoopState,
): Promise<void> =>
  invokeFinite('loop_save', {
    action: 'update',
    loop_id: loopId,
    expected_version: expectedVersion,
    name: definition.name,
    goal: definition.goal,
    schedule: definition.schedule,
    state,
    time_limit_seconds: definition.timeLimitSeconds,
  });

export const loopArchive = (loopId: string, expectedVersion: number): Promise<void> =>
  invokeFinite('loop_archive', { loop_id: loopId, expected_version: expectedVersion });

function decodeScheduleDefinition(value: unknown): LoopView {
  const definition = record(value, 'Loop');
  return {
    id: stringValue(definition.loopId, 'loopId'),
    projectId: stringValue(definition.repositoryId, 'repositoryId'),
    projectName: stringValue(definition.repositoryName, 'repositoryName'),
    name: stringValue(definition.name, 'name'),
    goal: stringValue(definition.goal, 'goal'),
    state: enumValue(definition.state, ['enabled', 'paused'], 'state'),
    schedule: decodeSchedule(definition.schedule),
    timeLimitSeconds: positiveNumber(definition.timeLimitSeconds, 'timeLimitSeconds'),
    nextDueAtMs: nullableNumber(definition.nextDueAtMs, 'nextDueAtMs'),
    version: positiveNumber(definition.version, 'version'),
  };
}

function decodeSchedule(value: unknown): LoopSchedule {
  const schedule = record(value, 'schedule');
  return {
    times: stringList(schedule.times, 'schedule.times'),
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

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${name} is invalid.`);
  return value.map((entry) => stringValue(entry, name));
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
