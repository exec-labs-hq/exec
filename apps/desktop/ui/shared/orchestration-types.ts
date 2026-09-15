/**
 * The renderer's view of delegation.
 *
 * These mirror the Rust `store::orchestration` serde shapes exactly (camelCase).
 * The durable truth is on this computer; these types describe what the native
 * commands hand back for the sidebar card, the parent strip, the worker context
 * strip, and the Skills and Roles page to render.
 *
 * Feature: `planning/features/2026-09-13-default-managed-chat-orchestration.md`.
 */

export type MutationCapability = 'read_only' | 'mutating';
export type InterfaceMode = 'managed' | 'terminal';

/**
 * How a worker is doing, derived natively from facts rather than mirrored.
 *
 * `quiet` is deliberately distinct from `stopped`: a silent agent is an
 * observation, and only an authoritative terminal event settles a worker as
 * stopped or failed.
 */
export type WorkerLiveness =
  | 'starting'
  | 'working'
  | 'needs_parent'
  | 'quiet'
  | 'ready'
  | 'stopped'
  | 'failed';

export interface WorkerView {
  id: string;
  roleId: string;
  roleName: string;
  planner: boolean;
  title: string;
  mutationCapability: MutationCapability;
  liveness: WorkerLiveness;
  generation: number;
  interfaceMode: InterfaceMode;
  harnessId: string;
  modelId: string | null;
  /** The worker's own chat tab, when it has one. */
  conversationId: string | null;
  /** The harness's own last words about what it did. Never a guess. */
  lastActivity: string | null;
  lastEventAtMs: number;
  startedAtMs: number | null;
  endedAtMs: number | null;
  /** True once this attempt could have written to the shared worktree. */
  mayHaveMutated: boolean;
  /** A finite code the renderer turns into a sentence. Never a vendor message. */
  failureCode: string | null;
  holdsWriteLease: boolean;
}

export interface PlanDecisionView {
  planId: string | null;
  decision: 'confirmed' | 'skipped';
  decidedBy: 'parent' | 'user';
  decidedAtMs: number;
  skipReason: string | null;
}

export interface RunView {
  runId: string;
  threadId: string;
  parentConversationId: string;
  parentTitle: string;
  createdAtMs: number;
  planDecision: PlanDecisionView | null;
  workers: WorkerView[];
}

export interface OrchestrationSettings {
  maxActiveWorkers: number;
  maxActiveMutationWorkers: number;
  openTabsInBackground: boolean;
  delegationEnabled: boolean;
}

export interface RoleCandidate {
  position: number;
  interfaceMode: InterfaceMode;
  harnessId: string;
  modelId: string | null;
}

export interface Role {
  id: string;
  builtIn: boolean;
  slug: string;
  name: string;
  summary: string;
  instructions: string;
  mutationCapability: MutationCapability;
  plannerCapability: boolean;
  /** An authored skill this role delivers ahead of the task, if any. */
  skillId: string | null;
  candidates: RoleCandidate[];
}

/** A role as the Skills and Roles page submits it. Ids and ownership are native. */
export interface RoleInput {
  id: string | null;
  name: string;
  summary: string;
  instructions: string;
  mutationCapability: MutationCapability;
  plannerCapability: boolean;
  skillId: string | null;
  candidates: Array<Omit<RoleCandidate, 'position'>>;
}

/**
 * A user-authored skill: organization state, shared across the workspace. This
 * is distinct from a built-in product skill (whose install status is a
 * `SkillInstallation`); a user skill is a document the team owns.
 */
export interface Skill {
  id: string;
  name: string;
  slug: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

/** A user skill as the page submits it. A null id means create. */
export interface SkillInput {
  id: string | null;
  name: string;
  body: string;
}

/** Where a published skill file landed on this computer. Machine-local fact. */
export interface SkillInstallation {
  destination: string;
  skillName: string;
  state: 'installed' | 'conflict' | 'unavailable';
  conflictDetail: string | null;
  observedAtMs: number;
}

export interface StartedWorker {
  workerId: string;
  runId: string;
  threadId: string;
  /** A managed worker's chat conversation; null for a terminal worker. */
  conversationId: string | null;
  /** A terminal worker's owned PTY, which its tab attaches to; null otherwise. */
  ptyId: string | null;
  harnessId: string;
  modelId: string | null;
  title: string;
  roleName: string;
}

/**
 * The one aggregate state a card or strip shows, computed once so no two
 * surfaces disagree about what a run is doing.
 *
 * Order of priority: a worker needing the parent wins, then failure, then any
 * live work, then a result waiting to be reviewed, then a settled run.
 */
export type RunAggregate =
  | 'preparing'
  | 'needs_parent'
  | 'working'
  | 'ready'
  | 'stopped';

/**
 * A short, honest sentence for the highest-priority worker in a run.
 *
 * The order is the whole rule: a worker needing its parent wins, then any live
 * work, then workers still starting, then a result waiting to be reviewed, and
 * only when none of those hold is the run stopped. A live worker always beats a
 * stopped sibling, so one failure never hides the workers still running.
 */
export function runAggregate(run: RunView): RunAggregate {
  if (run.workers.some((worker) => worker.liveness === 'needs_parent')) return 'needs_parent';
  if (run.workers.some((worker) => isWorking(worker.liveness))) return 'working';
  if (run.workers.some((worker) => worker.liveness === 'starting')) return 'preparing';
  if (run.workers.some((worker) => worker.liveness === 'ready')) return 'ready';
  return 'stopped';
}

/** Actively producing output, whether or not it has been quiet for a moment. */
function isWorking(liveness: WorkerLiveness): boolean {
  return liveness === 'working' || liveness === 'quiet';
}

/** How many workers are actively working, for the count in a strip. */
export function workingCount(run: RunView): number {
  return run.workers.filter((worker) => isWorking(worker.liveness)).length;
}

/** A human label for one liveness state, words and never colour alone. */
export function livenessLabel(worker: WorkerView): string {
  switch (worker.liveness) {
    case 'starting':
      return 'Starting';
    case 'working':
      return 'Working';
    case 'quiet':
      return 'No recent update';
    case 'needs_parent':
      return 'Needs review';
    case 'ready':
      return 'Ready to review';
    case 'stopped':
      return 'Stopped';
    case 'failed':
      return 'Stopped';
  }
}

/** The sentence a failure code becomes. Native never sends prose. */
export function failureSentence(code: string | null): string | null {
  switch (code) {
    case null:
      return null;
    case 'app_restart':
      return 'Exec restarted while this worker was running. Review changes before retrying.';
    case 'agent_unavailable':
      return 'That coding agent was unavailable.';
    case 'rate_limited':
      return 'That coding agent is rate-limited right now.';
    case 'task_dispatch_failed':
      return 'The task could not be delivered.';
    case 'user_stopped':
      return 'You stopped this worker.';
    case 'interrupted_before_start':
      return 'This worker was interrupted before it started.';
    default:
      return 'This worker stopped.';
  }
}

/** Compact elapsed time from a start instant, for a long-running worker. */
export function elapsedLabel(startedAtMs: number | null, nowMs: number): string | null {
  if (startedAtMs === null) return null;
  const minutes = Math.max(0, Math.round((nowMs - startedAtMs) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return `${hours}h`;
}
