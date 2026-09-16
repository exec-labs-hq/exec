import type { ChangeEntry } from '../../../entities/workspace/model/files.js';

/** One reviewer selected for a coordinator-owned review submission. */
export interface ReviewerSelection {
  runId: string;
  harnessId: string;
  modelId: string;
}

/** One durable admission request for a Plan revision review. */
export interface PlanReviewStartRequest {
  operationId: string;
  batchId: string;
  organizationId: string;
  planId: string;
  slug: string;
  worktreePath: string;
  planRevisionId: string;
  reviewers: ReviewerSelection[];
}

/** The durable answer to a review-admission request. */
export interface ReviewOperationStatus {
  operationId: string;
  batchId: string;
  phase: 'requested' | 'preparing' | 'admitted' | 'failed';
  /** True once the phase is an answer, so a poller knows when to stop. */
  settled: boolean;
  reasonCode: string | null;
}

export interface WorkspaceReviewRun {
  id: string;
  batchId: string;
  harnessId: string;
  modelId: string;
  reviewerOrder: number;
  commentLimit: number;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped';
  reasonCode: string | null;
  startedAt: number | null;
  completedAt: number | null;
}

/** One workspace submission against one captured Git tree. */
export interface WorkspaceReviewBatch {
  id: string;
  threadId: string;
  repositoryId: string;
  baseCommit: string;
  headCommit: string;
  treeOid: string;
  changedFileCount: number;
  createdAt: number;
  state: 'running' | 'completed';
  completedAt: number | null;
  runs: WorkspaceReviewRun[];
}

/**
 * Source reconstructed from the immutable Git tree a reviewer actually read.
 *
 * `unavailable` is a successful answer for an unanchored finding or one whose
 * retained Git objects no longer produce a text diff. Consumers keep its
 * comment instead of inventing a live-file comparison.
 */
export type WorkspaceReviewFindingView =
  | {
    kind: 'diff';
    change: ChangeEntry;
    original: string;
    modified: string;
    language: string;
    currentTreeOid: string | null;
  }
  | {
    kind: 'unavailable';
    currentTreeOid: string | null;
  };

/** Identifier-only invalidation notice. Review content is read separately. */
export interface ReviewChanged {
  scope: 'plan' | 'workspace';
  scopeId: string;
  batchId: string;
  runId: string | null;
  phase: 'admitted' | 'failed' | 'running' | 'settled';
}
