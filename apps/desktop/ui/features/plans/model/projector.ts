import type { SubPlanKind } from './contracts.js';

export interface AIReviewPreparation {
  relativePath: string;
  planRevisionId: string;
  planDigest: string;
}

/** One immutable document written to disk for a confirm. */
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

export interface PlanWorktreeBindingRecord {
  planId: string;
  slug?: string | null;
  threadId: string;
  worktreePath: string;
}

export interface PlanImplementationWorktreeRecord {
  planId: string;
  threadId: string;
  worktreePath: string;
  confirmedPlanRevisionId: string;
}

export interface PlanBaseDrift {
  plannedCommit: string;
  currentCommit: string;
}

/** A plan directory checked out in an active repository worktree. */
export interface WorktreePlan {
  threadId: string;
  worktreePath: string;
  slug: string;
  /** Present only when the checkout carries a revision manifest. */
  planId: string | null;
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

/** What an implementing agent declared it is doing. */
export interface CurrentTaskDeclaration {
  execTaskId: string;
  status: 'working' | 'blocked';
  note: string | null;
  digest: string;
}

/** One read of the active task declaration. */
export interface CurrentTaskRead {
  declaration: CurrentTaskDeclaration | null;
  reason: string | null;
}

export type PlanWorkState = 'preparing' | 'working' | 'waiting' | 'idle' | 'blocked' | 'stopped';

export interface PlanWorkTask {
  execTaskId: string;
  title: string;
}

/** Shared read model for the work strip, transcript delimiter, rail, and canvas. */
export interface PlanWorkContext {
  planId: string;
  planTitle: string;
  slug: string;
  agentLabel: string;
  state: PlanWorkState;
  drifted: boolean;
  currentTask: PlanWorkTask | null;
  nextTask: PlanWorkTask | null;
  completedCount: number;
  totalCount: number;
  blockedNote: string | null;
}
