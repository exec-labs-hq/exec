import type { LoopSchedule, LoopSettings, LoopState, LoopView } from './model/contracts.js';
import { getPreviewLoops } from './preview.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

export interface LoopDefinitionInput {
  repositoryId: string;
  name: string;
  goal: string;
  schedule: LoopSchedule | null;
  timeLimitSeconds: number;
  settings?: LoopSettings;
  planRef?: string | null;
}

export async function loopList(): Promise<LoopView[]> {
  if (isBrowserPreview) return getPreviewLoops();
  const value = await invokeFinite<unknown>('loop_list', {});
  if (!Array.isArray(value)) throw new Error('Loop list is invalid.');
  return value.map(decodeScheduleDefinition);
}

export const loopCreate = async (definition: LoopDefinitionInput): Promise<{ id?: string }> => {
  const result = await invokeFinite<unknown>('loop_save', {
    action: 'create',
    repository_id: definition.repositoryId,
    name: definition.name,
    goal: definition.goal,
    schedule: definition.schedule,
    time_limit_seconds: definition.timeLimitSeconds,
    ...(definition.settings ? { settings: definition.settings } : {}),
    ...(definition.planRef !== undefined ? { plan_ref: definition.planRef } : {}),
  });
  const id = typeof result === 'object' && result !== null && 'loopId' in result && typeof result.loopId === 'string'
    ? result.loopId
    : undefined;
  return id ? { id } : {};
};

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
    ...(definition.settings ? {settings: definition.settings} : {}),
    ...(definition.planRef !== undefined ? {plan_ref: definition.planRef} : {}),
  });

export const loopArchive = (loopId: string, expectedVersion: number): Promise<void> =>
  invokeFinite('loop_archive', { loop_id: loopId, expected_version: expectedVersion });

function decodeScheduleDefinition(value: unknown): LoopView {
  const definition = record(value, 'Loop');
  return {
    id: stringValue(definition.loopId, 'loopId'),
    projectId: stringValue(definition.repositoryId, 'repositoryId'),
    projectName: stringValue(definition.repositoryName, 'repositoryName'),
    ...(definition.latestRunId !== undefined ? {
      latestRunId: nullableString(definition.latestRunId, 'latestRunId'),
      latestRunPhase: definition.latestRunPhase === null ? null : enumValue(definition.latestRunPhase, ['queued','preparing','running','needs_human','settled'] as const, 'latestRunPhase'),
      latestRunNeedsHuman: booleanValue(definition.latestRunNeedsHuman),
      latestRunVerdict: definition.latestRunVerdict == null ? null : enumValue(definition.latestRunVerdict, ['achieved','continue','blocked'] as const, 'latestRunVerdict'),
    } : {}),
    name: stringValue(definition.name, 'name'),
    goal: stringValue(definition.goal, 'goal'),
    state: enumValue(definition.state, ['enabled', 'paused'], 'state'),
    schedule: definition.schedule === null ? null : decodeSchedule(definition.schedule),
    timeLimitSeconds: positiveNumber(definition.timeLimitSeconds, 'timeLimitSeconds'),
    nextDueAtMs: nullableNumber(definition.nextDueAtMs, 'nextDueAtMs'),
    version: positiveNumber(definition.version, 'version'),
    ...(definition.planPolicy !== undefined ? {settings: {
      harnessId: nullableString(definition.harnessId, 'harnessId'),
      modelId: nullableString(definition.modelId, 'modelId'),
      effort: nullableString(definition.effort, 'effort'),
      planPolicy: enumValue(definition.planPolicy, ['none', 'agent'], 'planPolicy'),
      deleteWorkspaceOnAchieved: booleanValue(definition.deleteWorkspaceOnAchieved),
    }, planRef: nullableString(definition.planRef, 'planRef'), completedAtMs: nullableNumber(definition.completedAtMs, 'completedAtMs'),
    pause: decodePause(definition.pause)} : {}),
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

function nullableString(value: unknown, name: string): string | null {
  return value === null ? null : stringValue(value, name);
}
function booleanValue(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Loop cleanup choice is invalid.');
  return value;
}

function decodePause(value: unknown): LoopView['pause'] {
  if (value === null) return null;
  const pause = record(value, 'Loop pause');
  return {
    source: enumValue(pause.source, ['user', 'system'], 'pause.source'),
    reason: nullableString(pause.reason, 'pause.reason'),
    pursuitId: nullableString(pause.pursuitId, 'pause.pursuitId'),
  };
}
