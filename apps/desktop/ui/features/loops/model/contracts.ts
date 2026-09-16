/** Canonical protocol DTOs for the Loops feature. */
export type LoopType = 'goal' | 'scheduled';
export type LoopState = 'enabled' | 'paused';

/** Every day in the Monday-first weekday mask used by Loop schedules. */
export const ALL_WEEKDAYS = 0b111_1111;

export type RunStatus =
  | 'queued'
  | 'preparing'
  | 'ready'
  | 'blocked'
  | 'failed'
  | 'time_limit_exceeded'
  | 'stopped';

export type TriggerKind = 'goal_initial' | 'schedule' | 'run_now';
export type LoopSyncState = 'synced' | 'waiting-for-connection' | 'needs-attention';

export interface LoopSchedule {
  localTime: string;
  weekdays: number;
  timezone: string;
}

export interface LoopRun {
  id: string;
  loopId: string;
  projectId: string;
  triggerKind: TriggerKind;
  status: RunStatus;
  scheduledForMs: number | null;
  version: number;
  definitionVersion: number;
  name: string;
  maxRunSeconds: number;
  deadlineAtMs: number | null;
  startedAtMs: number | null;
  terminalAtMs: number | null;
  reasonCode: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LoopAdmissionDecision {
  decidedAtMs: number;
  occurrenceMs: number | null;
  decision: 'admitted' | 'skipped';
  reasonCode: string;
}

export interface LoopView {
  id: string;
  organizationId: string;
  projectId: string;
  name: string;
  objective: string;
  type: LoopType;
  state: LoopState;
  schedule: LoopSchedule | null;
  maxRunSeconds: number;
  version: number;
  nextDueAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  projectName: string;
  latestRun: LoopRun | null;
  latestDecision: LoopAdmissionDecision | null;
  syncState: LoopSyncState;
}

export interface LoopDefinitionInput {
  projectId: string;
  name: string;
  objective: string;
  type: LoopType;
  schedule: LoopSchedule | null;
  maxRunSeconds: number;
}

export interface StartRunOutcome {
  runId: string | null;
  admitted: boolean;
  reasonCode: string | null;
}

export interface RunLocation {
  runId: string;
  threadId: string | null;
  reportAvailable: boolean;
}

export type ReportRead =
  | { state: 'available'; body: string; source: 'workspace' | 'branch' | 'project' }
  | { state: 'not-pulled' }
  | { state: 'not-written' }
  | { state: 'too-large' };

export interface LoopSubsystemHealth {
  subsystem: string;
  state: 'healthy' | 'delayed' | 'failed' | 'unknown';
  lastSuccessMs: number | null;
  lastFailureMs: number | null;
  lastFailureReason: string | null;
}

export interface LoopDiagnostics {
  subsystems: LoopSubsystemHealth[];
  waitingDepth: number;
  executingDepth: number;
  projectsAtCapacity: number;
  oldestWaitingAgeMs: number | null;
  outboxDepth: number;
}

export interface LoopWorkspaceEntry {
  threadId: string;
  runId: string;
  loopId: string;
  projectId: string;
  loopName: string;
  status: RunStatus;
}

/** Read-only projection of a Loop owned by another computer in the workspace. */
export interface TeamLoopRun {
  id: string;
  loopId: string;
  triggerKind: TriggerKind;
  status: RunStatus;
  reasonCode?: string | null;
  scheduledFor?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  projectedAt: string;
}

export interface TeamLoop {
  id: string;
  name: string;
  objective: string;
  type: LoopType;
  state: LoopState;
  ownerUserId: string;
  projectName: string;
  maxRunSeconds: number;
  latestRun?: TeamLoopRun | null;
}

export interface TeamLoopList {
  loops?: TeamLoop[];
}
