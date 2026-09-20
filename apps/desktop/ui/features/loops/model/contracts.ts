/** Typed local schedule-definition view models. */
export type LoopState = 'enabled' | 'paused';

/** Every day in the Monday-first weekday mask used by Goal schedules. */
export const ALL_WEEKDAYS = 0b111_1111;

export interface LoopSchedule {
  localTime: string;
  weekdays: number;
  timezone: string;
}

/** A Goal recurrence rendered by the retained schedule-definition surface. */
export interface LoopView {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  objective: string;
  state: LoopState;
  schedule: LoopSchedule;
  maxRunSeconds: number;
  nextDueAtMs: number | null;
  version: number;
}
