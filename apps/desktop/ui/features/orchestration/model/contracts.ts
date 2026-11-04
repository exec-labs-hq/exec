import type { PersonalResource, PersonalWorkerReceipt } from './personal-receipt.js';

/**
 * Renderer contracts for native-managed delegation.
 *
 * Rust owns durable truth. These camelCase shapes describe the authoritative
 * snapshots rendered by sidebar cards, strips, and settings.
 */

export type MutationCapability = 'read_only' | 'mutating';
export type InterfaceMode = 'managed' | 'terminal';
export type WorkerLiveness =
  | 'queued'
  | 'starting'
  | 'working'
  | 'waiting_for_children'
  | 'needs_parent'
  | 'quiet'
  | 'ready'
  | 'stopping'
  | 'stopped'
  | 'failed';
export type WorkerReportSource = 'explicit' | 'fallback';
export type StopScope = 'worker' | 'branch' | 'run';
export type StopTargetKind = 'leaf_worker' | 'sub_orchestrator' | 'root_orchestrator';
/** Durable control-plane responsibility, distinct from a configured agent role. */
export type OrchestrationWorkerRole = 'orchestrator' | 'worker';
export interface WorkerView {
  id: string;
  /** Direct durable parent. Null only for the one run root. */
  parentWorkerId: string | null;
  role: OrchestrationWorkerRole;
  /** Status-mirror detail supplied by the daemon, never parsed from chat. */
  headline: string | null;
  roleId: string;
  roleName: string;
  planner: boolean;
  title: string;
  mutationCapability: MutationCapability;
  liveness: WorkerLiveness;
  generation: number;
  interfaceMode: InterfaceMode | 'external';
  harnessId: string | null;
  modelId: string | null;
  modelEffort?: string | null;
  conversationId: string | null;
  terminalSlotId?: string | null;
  /** The plan task this worker executes, when it was started from a plan. */
  execTaskId?: string | null;
  /** Assigned task prompt or instruction for this worker. */
  task?: string | null;
  lastActivity: string | null;
  latestReport: string | null;
  /** Distinguishes an explicit worker report from a captured final message. */
  latestReportSource?: WorkerReportSource | null;
  latestReportRevision?: number | null;
  personalReceipt?: PersonalWorkerReceipt;
  /** Personal-only queue facts resolved from native dependencies and file ownership. */
  waitingOn?: {
    kind: 'writer_busy' | 'dependency_pending';
    workerId?: string;
    title?: string;
  };
  lastEventAtMs: number;
  startedAtMs: number | null;
  endedAtMs: number | null;
  mayHaveMutated: boolean;
  failureCode: string | null;
  holdsWriteLease: boolean;
  /** Where the agent sits in the tree. Messages are addressed by it. */
  path?: string | null;
  /** `worktree` when the agent works in its own temporary worktree. */
  isolation?: 'shared' | 'worktree';
  worktreeId?: string | null;
  /** `adhoc` for a worker made on the fly. */
  roleSource?: 'builtin' | 'settings' | 'adhoc';
  savedRoleId?: string | null;
  /** Questions this agent asked that still wait for an answer. */
  openQuestions?: number;
  /** True when this isolated worker's changes were promoted to the parent worktree. */
  promoted?: boolean;
}

/** Daemon-calculated scope shown before a person confirms a destructive stop. */
export interface StopPreview {
  runId: string;
  workerId: string;
  targetKind: StopTargetKind;
  scope: StopScope;
  activeTargetCount: number;
  activeDescendantCount: number;
  mayHavePartialChanges: boolean;
  treeVersion: string;
}

/** Durable stop intent accepted by the daemon before bounded teardown begins. */
export interface StopOperationStart {
  operation: {
    operationId: string;
    scope: StopScope;
    state: 'pending' | 'completed';
    targetCount: number;
  };
  created: boolean;
}
export interface PlanDecisionView {
  planId: string | null;
  decision: 'confirmed' | 'skipped';
  decidedBy: 'parent' | 'user';
  decidedAtMs: number;
  skipReason: string | null;
}
export type DelegationReceiptState = 'pending' | 'queued' | 'started' | 'refused' | 'settled';
export interface DelegationReceiptView {
  id: string;
  roleId: string;
  state: DelegationReceiptState;
  workerId: string | null;
  queueId: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}
export interface RunView {
  runId: string;
  threadId: string;
  parentConversationId: string | null;
  externalSessionId?: string | null;
  externalClientLabel?: string | null;
  externalConnectionState?: string | null;
  parentTitle: string;
  createdAtMs: number;
  planDecision: PlanDecisionView | null;
  workers: WorkerView[];
  // Optional while a renderer connected to an earlier daemon is upgraded.
  receipts?: DelegationReceiptView[];
  /** Task-level Artifact and Canvas manifests found natively; no worker association is proven. */
  personalResources?: PersonalResource[];
  /**
   * Set when autonomous progress has stopped and is waiting for a person.
   * Optional for the same upgrade reason.
   */
  wakesPausedAtMs?: number | null;
}

export interface OrchestrationSettings {
  openTabsInBackground: boolean;
  delegationEnabled: boolean;
  rsiSwarmEnabled?: boolean;
}

export interface RoleCandidate {
  position: number;
  interfaceMode: InterfaceMode;
  harnessId: string;
  modelId: string | null;
  modelEffort?: string | null;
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
  canDelegate?: boolean;
  skillId: string | null;
  candidates: RoleCandidate[];
}

export interface RoleInput {
  id: string | null;
  name: string;
  summary: string;
  instructions: string;
  mutationCapability: MutationCapability;
  plannerCapability: boolean;
  canDelegate?: boolean;
  skillId: string | null;
  clientRequestId?: string | null;
  candidates: Array<Omit<RoleCandidate, 'position'>>;
}

export interface Skill {
  id: string;
  name: string;
  slug: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface SkillInput {
  id: string | null;
  name: string;
  body: string;
}

export interface SkillInstallation {
  destination: string;
  skillName: string;
  state: 'installed' | 'conflict' | 'unavailable';
  conflictDetail: string | null;
  observedAtMs: number;
}

export interface DiscoveredSkill {
  name: string;
  label: string;
  description: string;
  sources: string[];
  scope: 'builtin' | 'workspace' | 'global';
  path?: string;
}

export interface SkillFileEntry {
  /** Forward-slash path relative to the skill folder. */
  path: string;
  size: number;
}

export interface StartedWorker {
  workerId: string;
  runId: string;
  threadId: string;
  conversationId: string | null;
  ptyId: string | null;
  harnessId: string;
  modelId: string | null;
  modelEffort?: string | null;
  title: string;
  roleName: string;
}

export type RunAggregate =
  | 'preparing'
  | 'needs_parent'
  | 'working'
  | 'waiting_for_children'
  | 'stopping'
  | 'ready'
  | 'failed'
  | 'stopped';

/**
 * What a paused run says.
 *
 * States the cause in the user's terms and names the action, because the run
 * will not move again until somebody takes it. No jargon: a person does not
 * need to know what a wake is to understand that progress stopped and a
 * button restarts it.
 */
export function pausedSentence(run: RunView): string {
  const total = run.workers.length;
  const noun = total === 1 ? 'worker' : 'workers';
  return `Paused after several automatic steps. ${total} ${noun}. Continue to carry on.`;
}

/** Whether this run is waiting for a person to approve continuing. */
export function isAwaitingHuman(run: RunView): boolean {
  return run.wakesPausedAtMs !== null && run.wakesPausedAtMs !== undefined;
}

export function runAggregate(run: RunView): RunAggregate {
  if (run.workers.some((worker) => worker.liveness === 'stopping')) return 'stopping';
  if (run.workers.some((worker) => worker.liveness === 'needs_parent')) return 'needs_parent';
  if (run.workers.some((worker) => worker.liveness === 'waiting_for_children')) return 'waiting_for_children';
  if (run.workers.some((worker) => isWorking(worker.liveness))) return 'working';
  if (run.workers.some((worker) => worker.liveness === 'starting')) return 'preparing';
  if (run.workers.some((worker) => worker.liveness === 'ready')) return 'ready';
  if (run.receipts?.some((receipt) => receipt.state === 'pending' || receipt.state === 'queued')) return 'preparing';
  if (run.workers.some((worker) => worker.liveness === 'failed')) return 'failed';
  return 'stopped';
}

function isWorking(liveness: WorkerLiveness): boolean {
  return liveness === 'working' || liveness === 'quiet' || liveness === 'waiting_for_children';
}

export function workingCount(run: RunView): number {
  return run.workers.filter((worker) => isWorking(worker.liveness)).length;
}

/**
 * The chat session a worker's tab shows, or null when it has none.
 *
 * A terminal worker also carries a conversation id, but only as the internal identity of its tool
 * capability and transcript. Its tab is the live terminal, so that id must never open a chat.
 */
export function workerChatSessionId(
  worker: Pick<WorkerView, 'interfaceMode' | 'conversationId'>,
): string | null {
  return worker.interfaceMode === 'managed' ? worker.conversationId : null;
}

/** A terminal worker opens its durable terminal tab, not a chat conversation. */
export function openableWorker(run: RunView): WorkerView | null {
  return run.workers.find((worker) => workerChatSessionId(worker) || worker.terminalSlotId) ?? null;
}

export function livenessLabel(worker: WorkerView): string {
  switch (worker.liveness) {
    case 'queued':
      return 'Queued';
    case 'starting':
      return 'Starting';
    case 'working':
      return 'Working';
    case 'waiting_for_children':
      return 'Waiting for workers';
    case 'quiet':
      return 'No recent update';
    case 'needs_parent':
      return 'Needs review';
    case 'ready':
      return 'Done';
    case 'stopping':
      return 'Stopping';
    case 'stopped':
    case 'failed':
      return 'Stopped';
  }
}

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
    case 'run_stopped':
      return 'This work was cancelled because its run stopped.';
    case 'role_removed':
      return 'That worker role no longer exists.';
    default:
      return 'This worker stopped.';
  }
}

/** One day. Past this a queued request is reported as waiting a long time. */
const QUEUE_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * How long a request has been queued, phrased for a person.
 *
 * Waiting is not a failure and never becomes one: work can sit here for days
 * inside a long-running plan. This only makes a long wait visible so somebody
 * can decide whether it means something.
 */
export function queuedWaitSentence(queuedForMs: number): string | null {
  if (queuedForMs < QUEUE_STALE_AFTER_MS) return null;
  const days = Math.floor(queuedForMs / QUEUE_STALE_AFTER_MS);
  return days <= 1 ? 'Waiting for a slot since yesterday.' : `Waiting for a slot for ${days} days.`;
}

export function delegationReceiptSentence(receipt: DelegationReceiptView): string {
  if (receipt.failureMessage) return receipt.failureMessage;
  if (receipt.state === 'queued') return 'Waiting for a worker slot.';
  if (receipt.state === 'pending') return 'Starting a worker.';
  if (receipt.state === 'refused') return 'This worker could not be started.';
  return 'This worker stopped.';
}

export function parentStatusSentence(run: RunView, nowMs: number): string {
  const total = run.workers.length;
  const latestReceipt = run.receipts?.at(-1);
  if (total === 0 && latestReceipt) return delegationReceiptSentence(latestReceipt);
  const working = workingCount(run);
  const needing = run.workers.filter((worker) => worker.liveness === 'needs_parent');
  const stopping = run.workers.filter((worker) => worker.liveness === 'stopping');
  const waiting = run.workers.filter((worker) => worker.liveness === 'waiting_for_children');
  const stopped = run.workers.filter((worker) => worker.liveness === 'stopped' || worker.liveness === 'failed');
  const ready = run.workers.filter((worker) => worker.liveness === 'ready');
  const parts = [`${total} ${total === 1 ? 'worker' : 'workers'}`];
  const longest = run.workers
    .filter((worker) => worker.liveness === 'working')
    .sort((a, b) => (a.startedAtMs ?? nowMs) - (b.startedAtMs ?? nowMs))[0];
  if (stopping[0]) parts.push('Stopping affected work');
  else if (needing[0]) parts.push(`${needing[0].roleName} needs review`);
  else if (waiting[0]) parts.push(`${waiting[0].roleName} waiting for workers`);
  else if (working > 0 && longest) {
    const elapsed = elapsedLabel(longest.startedAtMs, nowMs);
    parts.push(`${longest.roleName} working${elapsed ? ` ${elapsed}` : ''}${longest.lastActivity ? ` · ${longest.lastActivity}` : ''}`);
  } else if (run.workers.some((worker) => worker.liveness === 'starting')) parts.push('Preparing workers');
  else if (stopped[0]) parts.push(`${stopped[0].roleName} stopped. Review changes before retrying.`);
  else if (ready.length > 0) parts.push('Ready to review');
  return parts.join(' · ');
}

export function elapsedLabel(startedAtMs: number | null, nowMs: number): string | null {
  if (startedAtMs === null) return null;
  const minutes = Math.max(0, Math.round((nowMs - startedAtMs) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return String(minutes) + 'm';
  const hours = Math.round(minutes / 60);
  return String(hours) + 'h';
}
