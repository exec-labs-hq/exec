/**
 * Renderer models for Loops.
 *
 * These mirror what the native layer returns and nothing more. There is no
 * client-side derivation of state here on purpose: admission, capacity, status,
 * and the next run time are decided by the computer that owns the Loop, and a second
 * opinion computed in React would eventually disagree with the first.
 */

export type LoopType = 'goal' | 'scheduled';
export type LoopState = 'enabled' | 'paused';

/**
 * The local Run lifecycle.
 *
 * There is no `running`: this release prepares an isolated workspace and stops
 * there. A status that said otherwise would be a promise the product does not
 * keep yet.
 */
export type RunStatus =
  | 'queued'
  | 'preparing'
  | 'ready'
  | 'blocked'
  | 'failed'
  | 'time_limit_exceeded'
  | 'stopped';

export type TriggerKind = 'goal_initial' | 'schedule' | 'run_now';

/** How a Loop's organization copy is doing. Never affects whether it runs. */
export type LoopSyncState = 'synced' | 'waiting-for-connection' | 'needs-attention';

/**
 * A Loop's recurrence. `weekdays` is a seven-bit mask where bit 0 is Monday, so
 * 127 is every day. There is deliberately no separate daily-or-weekly field:
 * one fact, one representation, and the label is computed for display.
 */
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
  /** The Loop's name as it was when this Run was admitted, not as it is now. */
  name: string;
  maxRunSeconds: number;
  deadlineAtMs: number | null;
  startedAtMs: number | null;
  terminalAtMs: number | null;
  reasonCode: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

/** One recorded answer to "why did this run, or not". */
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

/** What the configuration form sends. It carries no version and no next-run
 *  time: those belong to the computer that owns the Loop. */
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

/** Where to look at a Run. Identities only: the renderer never sees a path. */
export interface RunLocation {
  runId: string;
  threadId: string | null;
  reportAvailable: boolean;
}

/**
 * A Run's report, and why it might not be here.
 *
 * `not-pulled` is the ordinary case for a report produced on somebody else's
 * computer: it lives in the repository, and it arrives with the next pull. It is a
 * state to explain, not an error to report.
 */
export type ReportRead =
  /**
   * `source` says who else can see this copy. `workspace` and `branch` are
   * both this computer only: the report has been written, and committed on the
   * Run's own branch, but nothing has merged or pushed it, so a teammate still
   * cannot read it. `project` means it is in the Project checkout, which is
   * what everybody gets with an ordinary pull.
   */
  | { state: 'available'; body: string; source: 'workspace' | 'branch' | 'project' }
  | { state: 'not-pulled' }
  | { state: 'not-written' }
  /** Something replaced the report with a file too large to be one. */
  | { state: 'too-large' };

/** Whether a report anybody else can read. */
export function reportIsShared(read: ReportRead): boolean {
  return read.state === 'available' && read.source === 'project';
}

/** How much of the background work behind Loops is keeping up. */
export interface LoopSubsystemHealth {
  subsystem: string;
  state: 'healthy' | 'delayed' | 'failed' | 'unknown';
  lastSuccessMs: number | null;
  lastFailureMs: number | null;
  lastFailureReason: string | null;
}

export interface LoopDiagnostics {
  subsystems: LoopSubsystemHealth[];
  /**
   * Runs waiting for a slot, and Runs currently executing.
   *
   * Two numbers rather than one, because they mean opposite things about
   * health. Work executing is the system doing its job. Work waiting is only a
   * problem when nothing is executing and no Project is at its limit.
   */
  waitingDepth: number;
  executingDepth: number;
  projectsAtCapacity: number;
  oldestWaitingAgeMs: number | null;
  outboxDepth: number;
}

export const ALL_WEEKDAYS = 0b111_1111;

/** The objective bound the native layer enforces, stated once for both sides. */
export const MAX_OBJECTIVE_BYTES = 16 * 1024;

/**
 * Fold pasted text into a Loop objective.
 *
 * A Loop has no conversation and no attachment store: its objective is the
 * whole of what every Run is asked to do. Text somebody pasted into the Home
 * composer before choosing Loop is part of what they meant, and carrying only
 * the typed line - which is what happened before - silently dropped the rest.
 *
 * Anything that would not fit within the bound is left out rather than cut in
 * half, and the caller says so: a truncated instruction is worse than an
 * absent one, because nothing on screen shows where it stopped.
 */
export function composeLoopObjective(
  typed: string,
  pasted: readonly { text: string }[],
): { objective: string; droppedPastedText: boolean } {
  const bodies = pasted.map((item) => item.text.trim()).filter((text) => text.length > 0);
  if (bodies.length === 0) return { objective: typed, droppedPastedText: false };
  const combined = [typed.trim(), ...bodies].filter(Boolean).join('\n\n');
  if (new TextEncoder().encode(combined).length <= MAX_OBJECTIVE_BYTES) {
    return { objective: combined, droppedPastedText: false };
  }
  return { objective: typed, droppedPastedText: true };
}

/**
 * Display state for a Loop row.
 *
 * Attention outranks paused, and paused outranks active, because a person
 * scanning the list is looking for what needs them first.
 */
export type LoopDisplayState = 'needs-attention' | 'paused' | 'active';

export function loopDisplayState(loop: LoopView): LoopDisplayState {
  const status = loop.latestRun?.status;
  if (status === 'blocked' || status === 'failed' || status === 'time_limit_exceeded') {
    return 'needs-attention';
  }
  return loop.state === 'paused' ? 'paused' : 'active';
}

/** Does this Run want a person to do something? */
export function runNeedsAttention(run: LoopRun | null): boolean {
  return (
    run?.status === 'blocked' ||
    run?.status === 'failed' ||
    run?.status === 'time_limit_exceeded'
  );
}

/**
 * A Run-backed workspace, for the Project tree.
 *
 * One workspace per Loop, not per Run: a Loop's Runs are sequential, so they
 * share one checkout and everything in it that Git does not track. Still
 * bounded natively, because a Project can have many Loops and a sidebar is not
 * a list of everything.
 */
export interface LoopWorkspaceEntry {
  threadId: string;
  runId: string;
  loopId: string;
  projectId: string;
  loopName: string;
  status: RunStatus;
}

/** The Loop's name, which is what a person recognises in a tree of workspaces.
 *
 *  Deliberately not "<name> - Run abc123" any more. The directory belongs to
 *  the Loop and every Run of it works there, so naming one Run would name the
 *  wrong thing the moment the next Run starts. */
export function loopWorkspaceTitle(entry: LoopWorkspaceEntry): string {
  return entry.loopName;
}
