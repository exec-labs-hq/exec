/** Typed local schedule-definition view models. */
export type LoopState = 'enabled' | 'paused';

/** The most times a single day can carry. */
export const MAX_TIMES_PER_DAY = 6;

/** Every day in the Monday-first weekday mask used by Loop schedules. */
export const ALL_WEEKDAYS = 0b111_1111;

export interface LoopSchedule {
  /** One to six `HH:MM` times a day, strictly increasing. */
  times: string[];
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
  schedule: LoopSchedule | null;
  timeLimitSeconds: number;
  nextDueAtMs: number | null;
  version: number;
  settings?: LoopSettings;
  planRef?: string | null;
  completedAtMs?: number | null;
  latestRunId?: string | null;
  latestRunPhase?: 'queued' | 'preparing' | 'running' | 'needs_human' | 'settled' | null;
  latestRunNeedsHuman?: boolean;
  latestRunVerdict?: 'achieved' | 'continue' | 'blocked' | null;
  pause?: {source: 'user' | 'system'; reason: string | null; pursuitId: string | null} | null;
}

export interface LoopSettings {
  harnessId: string | null;
  modelId: string | null;
  effort: string | null;
  planPolicy: 'none' | 'agent';
  deleteWorkspaceOnAchieved: boolean;
}

export const defaultLoopSettings = (): LoopSettings => ({
  harnessId: null, modelId: null, effort: null, planPolicy: 'agent', deleteWorkspaceOnAchieved: true,
});
