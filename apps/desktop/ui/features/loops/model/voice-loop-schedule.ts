import { ALL_WEEKDAYS, defaultLoopSettings, type LoopSchedule } from './contracts.js';
import type { LoopDefinitionInput } from '../api.js';
import { describeLoop } from './describe-loop.js';
import { budgetMaximum, draftProblem, emptyDraft, toScheduleDefinition } from './loop-configuration.js';
import { scheduleSummary } from './loop-presentation.js';
import { loopName, parseWeekdays, resolveZone, spokenTimes } from './voice-loop-fields.js';

export interface VoiceLoopScheduleArgs {
  repositoryId: string;
  harnessId: string;
  modelId: string | null;
  goal: string;
  name?: string;
  scheduled?: boolean;
  times?: readonly string[];
  weekdays?: readonly string[];
  timezone?: string;
  timeLimitMinutes?: number;
}

export type VoiceLoopBuildResult =
  | { ok: true; definition: LoopDefinitionInput; scheduleText: string; timeLimitMinutes: number }
  | { ok: false; error: string };

const fail = (error: string): VoiceLoopBuildResult => ({ ok: false, error });

export function buildVoiceLoopDefinition(input: VoiceLoopScheduleArgs): VoiceLoopBuildResult {
  const goal = input.goal.trim();
  if (!goal) return fail('What goal should the Loop work toward?');
  const zone = resolveZone(input.timezone);
  if (!zone) return fail(`Timezone "${input.timezone}" is not recognized. Use a name like America/New_York.`);
  const minutes = input.timeLimitMinutes;
  if (minutes !== undefined && !(Number.isFinite(minutes) && minutes > 0)) {
    return fail('The time limit must be a positive number of minutes.');
  }
  const times = spokenTimes(input.times);
  if (times === null) return fail('Schedule times must be valid 24-hour HH:MM values.');
  const dayMask = parseWeekdays(input.weekdays);
  if (dayMask === -1) return fail('Schedule weekdays were not recognized.');

  // The goal is prose: it never turns a Loop into a recurring one by itself.
  const described = describeLoop(goal);
  const scheduled = input.scheduled ?? ((times?.length ?? 0) > 0 || dayMask !== null);
  const stated = described.found.some((line) => line.startsWith('Runs at'));
  const runTimes = times?.length ? times : scheduled && stated ? described.schedule?.times : undefined;
  if (scheduled && !runTimes?.length) return fail('What time of day should this Loop run?');

  const schedule: LoopSchedule = {
    times: runTimes ?? ['09:00'],
    weekdays: dayMask ?? (scheduled && stated ? described.schedule?.weekdays : undefined) ?? ALL_WEEKDAYS,
    timezone: zone,
  };
  const draft = {
    ...emptyDraft(input.repositoryId, goal),
    name: loopName(input.name, described.name, goal),
    goal,
    scheduled,
    schedule,
    settings: { ...defaultLoopSettings(), harnessId: input.harnessId, modelId: input.modelId },
  };
  const maxBudget = budgetMaximum(draft);
  draft.timeLimitSeconds = minutes !== undefined
    ? Math.round(minutes * 60)
    : maxBudget >= 60 ? Math.min(draft.timeLimitSeconds, maxBudget) : draft.timeLimitSeconds;

  const problem = draftProblem(draft);
  if (problem) return fail(problem);
  const definition = toScheduleDefinition(draft);
  const scheduleText = definition.schedule
    ? `${scheduleSummary(definition.schedule)} (${definition.schedule.timezone})`
    : 'Manual';
  return { ok: true, definition, scheduleText, timeLimitMinutes: Math.round(definition.timeLimitSeconds / 60) };
}
