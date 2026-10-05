/** Typed local schedule-definition view models. */
export type LoopState = 'enabled' | 'paused';

/** Every day in the Monday-first weekday mask used by Loop schedules. */
export const ALL_WEEKDAYS = 0b111_1111;

export interface LoopSchedule {
  localTime: string;
  weekdays: number;
  timezone: string;
}

/** A Loop and its schedule, as the Loops screens show it. */
export interface LoopView {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  goal: string;
  state: LoopState;
  schedule: LoopSchedule;
  timeLimitSeconds: number;
  nextDueAtMs: number | null;
  version: number;
}
