import type {
  PlanReviewStartRequest,
  ReviewChanged,
  ReviewOperationStatus,
  ReviewerSelection,
  WorkspaceReviewBatch,
  WorkspaceReviewFindingView,
} from './model/contracts.js';
import type { WorkspaceReviewComment } from '../../entities/workspace/model/review.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { on } from '../../platform/tauri/events.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

/** Authorize the selected worktree and install its transient Review skill. */
export const reviewPrepareWorktree = (threadId: string): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('review_prepare_worktree', { thread_id: threadId });

/**
 * Admit one Plan review. This resolves when native durably owns the admission,
 * before provider work starts, so it acknowledges admission rather than a result.
 */
export const reviewStartPlanBatch = (
  request: PlanReviewStartRequest,
): Promise<{ operationId: string }> => invokeFinite('review_start_plan_batch', {
  operation_id: request.operationId,
  batch_id: request.batchId,
  organization_id: request.organizationId,
  plan_id: request.planId,
  slug: request.slug,
  worktree_path: request.worktreePath,
  plan_revision_id: request.planRevisionId,
  reviewers: request.reviewers,
});

/** Admit one workspace review against the worktree this thread owns. */
export const reviewStartWorkspaceBatch = (request: {
  operationId: string;
  batchId: string;
  threadId: string;
  reviewers: ReviewerSelection[];
  secretsAcknowledged: boolean;
}): Promise<{ operationId: string }> => invokeFinite('review_start_workspace_batch', {
  operation_id: request.operationId,
  batch_id: request.batchId,
  thread_id: request.threadId,
  reviewers: request.reviewers,
  secrets_acknowledged: request.secretsAcknowledged,
});

/** Workspace source-disclosure approval is a durable native admission gate. */
export const reviewConsentedProviders = (): Promise<string[]> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('review_consented_providers', {});

export const reviewGrantProviderConsent = (harnessId: string): Promise<void> =>
  invokeFinite('review_grant_provider_consent', { harness_id: harnessId });

export const reviewRevokeProviderConsent = (): Promise<void> =>
  invokeFinite('review_revoke_provider_consent', {});

export const reviewSecretShapedPaths = (paths: readonly string[]): Promise<string[]> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('review_secret_shaped_paths', { paths });

export const reviewListWorkspaceBatches = (threadId: string): Promise<WorkspaceReviewBatch[]> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('review_list_workspace_batches', { thread_id: threadId });

export const reviewWorkspaceComments = (batchId: string): Promise<WorkspaceReviewComment[]> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('review_workspace_comments', { batch_id: batchId });

/** Resolve a finding only to the immutable tree that its reviewer read. */
export const reviewWorkspaceFindingView = (
  batchId: string,
  commentId: string,
): Promise<WorkspaceReviewFindingView> =>
  isBrowserPreview
    ? Promise.resolve({ kind: 'unavailable', currentTreeOid: null })
    : invokeFinite('review_workspace_finding_view', {
      batch_id: batchId,
      comment_id: commentId,
    });

/** Null means the worktree's current tree is unknown, never that it matches. */
export const reviewCurrentTree = (threadId: string): Promise<string | null> =>
  isBrowserPreview ? Promise.resolve(null) : invokeFinite('review_current_tree', { thread_id: threadId });

/** Read an admission's durable state after a listener event was missed. */
export const reviewOperationStatus = (
  operationId: string,
): Promise<ReviewOperationStatus | null> =>
  invokeFinite('review_operation_status', { operation_id: operationId });

export const reviewStopRun = (runId: string): Promise<void> =>
  invokeFinite('review_stop_run', { run_id: runId });

export const reviewStopBatch = (batchId: string): Promise<void> =>
  invokeFinite('review_stop_batch', { batch_id: batchId });

/** Ask the coordinator to resolve only durable reviews left open by a prior process. */
export const reviewReconcile = (): Promise<void> => invokeFinite('review_reconcile', {});

/** Identifier-only review events invalidate projections; they never carry review content. */
export const onReviewChanged = (handler: (change: ReviewChanged) => void) =>
  isBrowserPreview ? Promise.resolve(() => {}) : on('review:changed', handler);
