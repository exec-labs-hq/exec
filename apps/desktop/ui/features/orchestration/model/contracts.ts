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
  modelEffort?: string | null;
  conversationId: string | null;
  terminalSlotId?: string | null;
  lastActivity: string | null;
  latestReport: string | null;
  lastEventAtMs: number;
  startedAtMs: number | null;
  endedAtMs: number | null;
  mayHaveMutated: boolean;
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
  parentConversationId: string;
  parentTitle: string;
  createdAtMs: number;
  planDecision: PlanDecisionView | null;
  workers: WorkerView[];
  // Optional while a renderer connected to an earlier daemon is upgraded.
  receipts?: DelegationReceiptView[];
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
  skillId: string | null;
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
  | 'ready'
  | 'stopped';

export function runAggregate(run: RunView): RunAggregate {
  if (run.workers.some((worker) => worker.liveness === 'needs_parent')) return 'needs_parent';
  if (run.workers.some((worker) => isWorking(worker.liveness))) return 'working';
  if (run.workers.some((worker) => worker.liveness === 'starting')) return 'preparing';
  if (run.workers.some((worker) => worker.liveness === 'ready')) return 'ready';
  if (run.receipts?.some((receipt) => receipt.state === 'pending' || receipt.state === 'queued')) return 'preparing';
  return 'stopped';
}

function isWorking(liveness: WorkerLiveness): boolean {
  return liveness === 'working' || liveness === 'quiet';
}

export function workingCount(run: RunView): number {
  return run.workers.filter((worker) => isWorking(worker.liveness)).length;
}

/** A terminal worker opens its durable terminal tab, not a chat conversation. */
export function openableWorker(run: RunView): WorkerView | null {
  return run.workers.find((worker) => worker.conversationId || worker.terminalSlotId) ?? null;
}

export function livenessLabel(worker: WorkerView): string {
  switch (worker.liveness) {
    case 'queued':
      return 'Queued';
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
    default:
      return 'This worker stopped.';
  }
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
  const stopped = run.workers.filter((worker) => worker.liveness === 'stopped' || worker.liveness === 'failed');
  const ready = run.workers.filter((worker) => worker.liveness === 'ready');
  const parts = [`${total} ${total === 1 ? 'worker' : 'workers'}`];
  const longest = run.workers
    .filter((worker) => worker.liveness === 'working')
    .sort((a, b) => (a.startedAtMs ?? nowMs) - (b.startedAtMs ?? nowMs))[0];
  if (needing[0]) parts.push(`${needing[0].roleName} needs review`);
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
