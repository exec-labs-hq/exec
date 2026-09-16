import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { ALL_WEEKDAYS, type LoopDefinitionInput, type LoopSchedule, type LoopType, type LoopView } from './contracts.js';
import { hasWeekday } from './loop-presentation.js';

/** Bounded choices, plus the honest note that this is a limit and not a budget. */
export const TIME_LIMITS = [900, 1800, 3600, 7200, 14_400, 28_800];

export interface LoopDraft {
  name: string;
  projectId: string;
  objective: string;
  type: LoopType;
  schedule: LoopSchedule;
  maxRunSeconds: number;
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
export function emptyDraft(projectId = '', objective = ''): LoopDraft {
  return {
    name: '',
    projectId,
    objective,
    type: 'goal',
    schedule: {
      localTime: '09:00',
      weekdays: ALL_WEEKDAYS,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    },
    maxRunSeconds: 7200,
  };
}

export function draftFromLoop(loop: LoopView): LoopDraft {
  return {
    name: loop.name,
    projectId: loop.projectId,
    objective: loop.objective,
    type: loop.type,
    schedule: loop.schedule ?? emptyDraft().schedule,
    maxRunSeconds: loop.maxRunSeconds,
  };
}

export function toDefinition(draft: LoopDraft): LoopDefinitionInput {
  return {
    projectId: draft.projectId,
    name: draft.name.trim(),
    objective: draft.objective.trim(),
    type: draft.type,
    schedule: draft.type === 'scheduled' ? draft.schedule : null,
    maxRunSeconds: draft.maxRunSeconds,
  };
}

/** The shortest gap between selected weekdays in the Monday-first mask. */
export function shortestIntervalSeconds(weekdays: number): number {
  const day = 24 * 60 * 60;
  if (weekdays < 1 || weekdays > ALL_WEEKDAYS) return 0;
  let shortest = 7;
  for (let from = 0; from < 7; from += 1) {
    if (!hasWeekday(weekdays, from)) continue;
    for (let gap = 1; gap <= 7; gap += 1) {
      if (hasWeekday(weekdays, (from + gap) % 7)) {
        shortest = Math.min(shortest, gap);
        break;
      }
    }
  }
  return shortest * day;
}

/** Every reason a draft cannot be saved before the store evaluates it. */
export function draftProblem(draft: LoopDraft): string | null {
  if (!draft.name.trim()) return 'Give this Loop a name.';
  if (!draft.projectId) return 'Choose a Project.';
  if (!draft.objective.trim()) return 'Describe what this Loop should do.';
  if (draft.type === 'scheduled') {
    if (draft.schedule.weekdays === 0) return 'Choose at least one day.';
    if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(draft.schedule.localTime)) {
      return 'Enter a time as HH:MM.';
    }
    if (draft.maxRunSeconds >= shortestIntervalSeconds(draft.schedule.weekdays)) {
      return 'Shorten the time limit so a Run finishes before the next one is due.';
    }
  }
  return null;
}
