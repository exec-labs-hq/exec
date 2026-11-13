import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { defaultLoopSettings, ALL_WEEKDAYS, MAX_TIMES_PER_DAY, type LoopSettings, type LoopSchedule, type LoopView } from './contracts.js';
import { hasWeekday } from './loop-presentation.js';
import { parseLocalTime } from './schedule-preview.js';
import { normalizeTimes } from './schedule-times.js';
/** Seconds kept free between the end of one pursuit and the next time. */
const PURSUIT_MARGIN_SECONDS = 600;

/** Bounded choices, plus the honest note that this is a limit and not a budget. */
export const TIME_LIMITS = [900, 1800, 3600, 7200, 14_400, 28_800];

export interface LoopDraft {
  name: string;
  projectId: string;
  goal: string;
  schedule: LoopSchedule;
  scheduled?: boolean;
  timeLimitSeconds: number;
  settings?: LoopSettings;
  planRef?: string | null;
}

export interface LoopConfigurationProps {
  heading: string;
  submitLabel: string;
  draft: LoopDraft;
  projects: Repository[];
  busy: boolean;
  error: string | null;
  /** An existing Loop retains the trigger it was created with. */
  editing?: boolean;
  onChange: (draft: LoopDraft) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

/** A new Loop starts daily at 09:00 in the reader's own timezone. */
export function emptyDraft(projectId = '', goal = ''): LoopDraft {
  return {
    name: '',
    scheduled: true,
    projectId,
    goal,
    schedule: {
      times: ['09:00'],
      weekdays: ALL_WEEKDAYS,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    },
    timeLimitSeconds: 7200,
    settings: defaultLoopSettings(),
    planRef: null,
  };
}

export function draftFromLoop(loop: LoopView): LoopDraft {
  return {
    name: loop.name,
    projectId: loop.projectId,
    goal: loop.goal,
    schedule: loop.schedule ?? emptyDraft().schedule,
    scheduled: loop.schedule !== null,
    timeLimitSeconds: loop.timeLimitSeconds,
    settings: loop.settings ?? defaultLoopSettings(),
    planRef: loop.planRef ?? null,
  };
}

/** A Loop now owns recurring definitions only. The board owns execution. */
export function toScheduleDefinition(draft: LoopDraft): {
  repositoryId: string;
  name: string;
  goal: string;
  schedule: LoopSchedule | null;
  timeLimitSeconds: number;
  settings?: LoopSettings;
  planRef?: string | null;
} {
  return {
    repositoryId: draft.projectId,
    name: draft.name.trim(),
    goal: draft.goal.trim(),
    schedule: draft.scheduled === false ? null : { ...draft.schedule, times: normalizeTimes(draft.schedule.times) },
    timeLimitSeconds: draft.timeLimitSeconds,
    settings: draft.settings ?? defaultLoopSettings(),
    planRef: draft.planRef ?? null,
  };
}

/** The shortest gap between selected weekdays in the Monday-first mask. */
export function shortestIntervalSeconds(weekdays: number, times: string[]): number {
  const week = 7 * 24 * 60;
  if (weekdays < 1 || weekdays > ALL_WEEKDAYS || times.length === 0) return 0;
  const minutes = times.map((time) => {
    const parts = parseLocalTime(time);
    return parts ? parts.hours * 60 + parts.minutes : 0;
  });
  const occurrences = [0, 1, 2, 3, 4, 5, 6]
    .filter((day) => hasWeekday(weekdays, day))
    .flatMap((day) => minutes.map((minute) => day * 24 * 60 + minute))
    .sort((left, right) => left - right);
  let shortest = occurrences[0]! + week - occurrences[occurrences.length - 1]!;
  for (let index = 1; index < occurrences.length; index += 1) {
    const gap = occurrences[index]! - occurrences[index - 1]!;
    if (gap > 0) shortest = Math.min(shortest, gap);
  }
  return shortest * 60;
}

/** Every reason a draft cannot be saved before the store evaluates it. */
export function draftProblem(draft: LoopDraft): string | null {
  if (!draft.name.trim()) return 'Give this Loop a name.';
  if (!draft.projectId) return 'Choose a Project.';
  if (!draft.goal.trim()) return 'Describe what this Loop should do.';
  if (new TextEncoder().encode(draft.goal.trim()).length > 16 * 1024) return 'Keep the goal under 16 KB.';
  const budgetProblem = !Number.isInteger(draft.timeLimitSeconds) || draft.timeLimitSeconds < 60 || draft.timeLimitSeconds > 28_800 ? 'Choose a time limit between one minute and eight hours.' : null;
  if (draft.scheduled === false) return budgetProblem;
  if (draft.schedule.weekdays === 0) return 'Choose at least one day.';
  const { times } = draft.schedule;
  if (times.length === 0 || times.length > MAX_TIMES_PER_DAY) return 'Choose one to six times.';
  if (times.some((time) => !parseLocalTime(time))) return 'Enter a time as HH:MM.';
  if (times.some((time, index) => index > 0 && times[index - 1]! >= time)) {
    return 'List the times from earliest to latest, each once.';
  }
  const interval = shortestIntervalSeconds(draft.schedule.weekdays, times);
  if (interval < 60 + PURSUIT_MARGIN_SECONDS) {
    return 'Space scheduled times at least 15 minutes apart so each pursuit has time to run.';
  }
  if (draft.timeLimitSeconds + PURSUIT_MARGIN_SECONDS > interval) {
    return 'Shorten the time limit so a scheduled execution finishes before the next one is due.';
  }
  return budgetProblem;
}

export function budgetMaximum(draft: LoopDraft): number {
  if (draft.scheduled === false) return 28_800;
  const available = shortestIntervalSeconds(draft.schedule.weekdays, normalizeTimes(draft.schedule.times)) - PURSUIT_MARGIN_SECONDS;
  if (available < 60) return 0;
  if (available < 300) return Math.floor(available / 60) * 60;
  return Math.min(28_800, Math.floor(available / 300) * 300);
}
export function budgetChoices(draft: LoopDraft): number[] {
  const maximum = budgetMaximum(draft);
  const choices = TIME_LIMITS.filter((seconds) => seconds <= maximum);
  if (maximum >= 60 && !choices.includes(maximum)) choices.push(maximum);
  if (Number.isInteger(draft.timeLimitSeconds) && draft.timeLimitSeconds >= 60 && draft.timeLimitSeconds <= maximum && !choices.includes(draft.timeLimitSeconds)) choices.push(draft.timeLimitSeconds);
  return choices.sort((left, right) => left - right);
}
