/**
 * Cloud cadence-plan contract shared across windows.
 *
 * These mirror the Go API's JSON exactly (camelCase). Content truth still lives
 * on disk in `.exec/`; these types describe the lagging org-scoped index the
 * Artifacts library, Plan tab, and review UI read from.
 */

export type PlanStatus =
  | 'backlog'
  | 'planning'
  | 'in_progress'
  | 'review'
  | 'done'
  | 'blocked';

export type PlanPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';

export type SubPlanKind = 'implementation' | 'verification';
export type SubPlanStatus = 'todo' | 'in_progress' | 'done' | 'blocked';
export type SubPlanAttention = 'none' | 'needs_evidence' | 'ambiguous_id' | 'orphaned';

export interface RemotePlan {
  id: string;
  organizationId: string;
  cloudRepositoryId: string;
  ownerUserId: string;
  title: string;
  slug: string;
  status: PlanStatus;
  priority: PlanPriority;
  branch: string;
  baseCommit?: string;
  confirmedPlanRevisionId?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  repositoryName: string;
  canonicalRemote: string;
  repositoryOrigin: string;
}

export interface RemoteSubPlan {
  id: string;
  planId: string;
  execTaskId: string;
  title: string;
  position: number;
  kind: SubPlanKind;
  status: SubPlanStatus;
  attention: SubPlanAttention;
  evidence?: string;
  version: number;
  updatedAt: string;
}

export interface PlanDetail {
  plan: RemotePlan;
  subPlans: RemoteSubPlan[];
  /** Immutable confirmed body available when this device has no local worktree. */
  confirmedPlanBody?: string;
  /** AI reviewers only; human review is comment threads. */
  reviewers: PlanReviewer[];
  comments: PlanComment[];
  /** AI verdicts only; a person's opinion lives in a comment thread. */
  reviews: PlanReview[];
  reviewRuns: PlanReviewRun[];
  /** One entry per submission. State and completion are derived from the runs. */
  reviewBatches: PlanReviewBatch[];
}

export interface PlanReviewer {
  id: string;
  planId: string;
  kind: 'human' | 'ai';
  userId?: string;
  harnessId?: string;
  modelId?: string;
  state: 'invited' | 'active';
  createdAt: string;
}

export type CommentState = 'open' | 'resolved';

/**
 * One node of a comment thread. A root carries the anchor and the state; a
 * reply carries `parentCommentId` and nothing structural of its own. The API
 * fixes depth at one, so this type can never describe a deeper tree.
 */
export interface PlanComment {
  id: string;
  planId: string;
  planRevisionId: string;
  parentCommentId?: string;
  source: 'human' | 'ai';
  authorUserId?: string;
  authorRef: string;
  anchorSection: string;
  anchorSelection: string;
  body: string;
  severity?: 'low' | 'med' | 'high';
  suggestedFix?: string;
  aiRunId?: string;
  state: CommentState;
  resolvedByUserId?: string;
  resolvedAt?: string;
  createdAt: string;
}

export interface PlanReview {
  id: string;
  planId: string;
  planRevisionId: string;
  reviewerUserId?: string;
  kind: 'human' | 'ai';
  verdict: 'approved' | 'changes_requested';
  aiRunId?: string;
  createdAt: string;
}

/**
 * One reviewer inside a submission.
 *
 * `queued` is admitted but not started: the durable row exists before a harness
 * session does. `stopped` is the person's own decision and is deliberately not
 * a failure carrying a reason code to say so.
 */
export interface PlanReviewRun {
  id: string;
  planId: string;
  batchId: string;
  planRevisionId: string;
  harnessId: string;
  modelId: string;
  /** Submitted position, stable across reloads and completion races. */
  reviewerOrder: number;
  /** This run's share of the batch's comment ceiling. */
  commentLimit: number;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped';
  reasonCode?: string;
  createdAt: string;
  completedAt?: string;
}

/**
 * One submission: one immutable input and one to three ordered reviewers.
 *
 * `state` and `completedAt` are projections of the batch's own runs, computed
 * once by the service. Nothing stores them, because a stored copy could
 * disagree with the rows it summarizes and the copy is what would be shown.
 */
export interface PlanReviewBatch {
  id: string;
  organizationId: string;
  planId: string;
  planRevisionId: string;
  planDigest: string;
  createdByUserId: string;
  createdAt: string;
  state: 'running' | 'completed';
  completedAt?: string;
}

export interface AIReviewPreparation {
  relativePath: string;
  planRevisionId: string;
  planDigest: string;
}

export interface PlanListPage {
  plans: RemotePlan[];
  nextCursor: string;
}

/** One immutable document written to disk for a confirm (plan.md, a PRD, or a
 *  task definition). */
export interface PublishDocumentInput {
  logicalPath: string;
  kind: 'plan' | 'technical_prd' | 'design_prd' | 'task';
  execTaskId?: string;
  body: string;
}

/** One checklist item mirrored to the index at confirm time. */
export interface PublishSubPlanInput {
  execTaskId: string;
  title: string;
  position: number;
  kind: SubPlanKind;
}

/** The disk facts a publish produced, plus whether the index accepted them. */
export interface PublishResult {
  planRevisionId: string;
  aggregateDigest: string;
  treeHash: string;
  indexed: boolean;
  indexError?: string;
}

/** A local mutable draft and the digest required for its next guarded save. */
export interface WorkingPlanReadResult {
  body: string | null;
  digest: string | null;
}

export interface WorkingPlanWriteResult {
  digest: string;
}

export interface PlanContentDriftResult {
  confirmed: boolean;
  contentDrift: boolean;
}

export type PlanGitPropagationState = 'not_committed' | 'committed_not_shared' | 'shared';

export interface PlanGitPropagationObservation {
  confirmedBlob: string;
  observedHeadCommit: string | null;
  committedHere: boolean;
  shared: boolean;
  state: PlanGitPropagationState;
}

/** The outcome of one progress-area ingest pass. */
export interface IngestResult {
  scanned: number;
  transitioned: number;
}

/** Portable, client-supplied plan-creation input. The id is client-reserved so
 *  a retried create returns the same plan instead of duplicating it. */
export interface CreatePlanInput {
  id: string;
  title: string;
  slug: string;
  canonicalRemote: string;
  repositoryOrigin: 'remote' | 'local';
  repositoryName: string;
  branch: string;
  baseCommit: string;
}

// --- current plan work -------------------------------------------------------

/**
 * What an implementing agent declared it is doing.
 *
 * This is the one fact the product could not previously answer. It is written by
 * the agent into a bounded, untracked file and read back by native code; nothing
 * here is inferred from a prompt, a tool call, or a finished turn.
 */
export interface CurrentTaskDeclaration {
  execTaskId: string;
  status: 'working' | 'blocked';
  note: string | null;
  digest: string;
}

/**
 * One read of the declaration.
 *
 * Three outcomes, and they are not interchangeable. A declaration means name the
 * task. Neither field set means the agent has not chosen yet, which is honest
 * preparation. A `reason` with no declaration means disk was unreadable or
 * malformed, and the caller must keep showing what it last understood rather
 * than blanking a correct answer.
 */
export interface CurrentTaskRead {
  declaration: CurrentTaskDeclaration | null;
  reason: string | null;
}

/**
 * Plain-language states for the current plan work. Derived, never stored.
 *
 * `waiting` and `idle` are separate on purpose. `waiting` means the conversation
 * holds something addressed to the person, an approval or a question. `idle`
 * means the turn simply ended. Collapsing them would either invent a question
 * that was never asked or hide a real one.
 */
export type PlanWorkState = 'preparing' | 'working' | 'waiting' | 'idle' | 'blocked' | 'stopped';

export interface PlanWorkTask {
  execTaskId: string;
  title: string;
}

/** Everything the workspace strip, the Plan rail, the transcript delimiter, and
 *  the Canvas checklist need, resolved once so the four surfaces cannot drift. */
export interface PlanWorkContext {
  planId: string;
  planTitle: string;
  slug: string;
  /** Display name of the agent, e.g. `Codex`. Empty when it cannot be resolved. */
  agentLabel: string;
  state: PlanWorkState;
  /** The declared task no longer exists in the confirmed plan. */
  drifted: boolean;
  currentTask: PlanWorkTask | null;
  nextTask: PlanWorkTask | null;
  completedCount: number;
  totalCount: number;
  blockedNote: string | null;
}
