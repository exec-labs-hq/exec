export type GoalOrigin = 'chat' | 'plan' | 'schedule';
export type GoalPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';
export type RunPhase = 'planning' | 'preparing' | 'running' | 'needs_human' | 'review' | 'settled';
export type RunOutcome = 'succeeded' | 'failed' | 'stopped' | 'time_limit_exceeded';

/** One durable Goal as the daemon returns it. */
export interface GoalRecord {
  id: string;
  userId: string;
  organizationId: string;
  repositoryId: string;
  slug: string;
  key: string;
  title: string;
  objective: string;
  origin: GoalOrigin;
  planId: string | null;
  priority: GoalPriority;
  version: number;
  createdAtMs: number;
  updatedAtMs: number;
  archivedAtMs: number | null;
}
