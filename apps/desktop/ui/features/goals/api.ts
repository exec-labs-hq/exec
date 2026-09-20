import type {
  CommentState,
  CreatePlanInput,
  PlanDetail,
  PlanListPage,
  PlanPriority,
  RemotePlan,
} from './model/contracts.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';
import { planCloudUnavailable } from './api/preview.js';

export const planList = (
  organizationId: string,
  options?: { repositoryId?: string; status?: string; cursor?: string; limit?: number },
): Promise<PlanListPage> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('plan_list', {
    organization_id: organizationId,
    repository_id: options?.repositoryId ?? null,
    status: options?.status ?? null,
    cursor: options?.cursor ?? null,
    limit: options?.limit ?? null,
  });

export const planGet = (organizationId: string, planId: string): Promise<PlanDetail> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('plan_get', {
    organization_id: organizationId, plan_id: planId,
  });

export const planCreate = (
  organizationId: string,
  input: CreatePlanInput,
): Promise<{ plan: RemotePlan }> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('plan_create', {
    organization_id: organizationId,
    id: input.id,
    title: input.title,
    slug: input.slug,
    canonical_remote: input.canonicalRemote,
    repository_origin: input.repositoryOrigin,
    repository_name: input.repositoryName,
    branch: input.branch,
    base_commit: input.baseCommit,
  });

export const planAddComment = (
  organizationId: string, planId: string, commentId: string, planRevisionId: string,
  parentCommentId: string | null, anchorSection: string, anchorSelection: string,
  body: string, idempotencyKey: string,
): Promise<PlanDetail> => invokeFinite('plan_add_comment', {
  organization_id: organizationId, plan_id: planId, comment_id: commentId,
  plan_revision_id: planRevisionId, parent_comment_id: parentCommentId,
  anchor_section: anchorSection, anchor_selection: anchorSelection,
  body, idempotency_key: idempotencyKey,
});

export const planSetCommentState = (
  organizationId: string, planId: string, commentId: string,
  state: CommentState, idempotencyKey: string,
): Promise<PlanDetail> => invokeFinite('plan_set_comment_state', {
  organization_id: organizationId, plan_id: planId, comment_id: commentId,
  state, idempotency_key: idempotencyKey,
});

export const planSetPriority = (
  organizationId: string, planId: string, priority: PlanPriority, expectedVersion: number, idempotencyKey: string,
): Promise<PlanDetail> => invokeFinite('plan_set_priority', {
  organization_id: organizationId, plan_id: planId, priority, expected_version: expectedVersion, idempotency_key: idempotencyKey,
});

export const planStartAIReview = (
  organizationId: string,
  planId: string,
  runId: string,
  planRevisionId: string,
  harnessId: string,
  modelId: string,
  idempotencyKey: string,
): Promise<PlanDetail> => invokeFinite('plan_start_ai_review', {
  organization_id: organizationId,
  plan_id: planId,
  run_id: runId,
  plan_revision_id: planRevisionId,
  harness_id: harnessId,
  model_id: modelId,
  idempotency_key: idempotencyKey,
});
