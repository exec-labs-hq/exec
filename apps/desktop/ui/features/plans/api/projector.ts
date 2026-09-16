import type {
  AIReviewPreparation,
  CurrentTaskRead,
  IngestResult,
  PublishDocumentInput,
  PublishResult,
  PublishSubPlanInput,
} from '../model/projector.js';
import type { PlanDetail } from '../model/contracts.js';
import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import { planCloudUnavailable } from './preview.js';

export const execPrepareAIReview = (
  slug: string,
  runId: string,
  worktreePath: string,
): Promise<AIReviewPreparation> => invokeFinite('exec_prepare_ai_review', {
  slug,
  run_id: runId,
  worktree_path: worktreePath,
});

export const execIngestAIReview = (
  organizationId: string,
  planId: string,
  slug: string,
  runId: string,
  worktreePath: string,
  harnessId: string,
  modelId: string,
  planRevisionId: string,
  planDigest: string,
): Promise<PlanDetail> => invokeFinite('exec_ingest_ai_review', {
  organization_id: organizationId,
  plan_id: planId,
  slug,
  run_id: runId,
  worktree_path: worktreePath,
  harness_id: harnessId,
  model_id: modelId,
  plan_revision_id: planRevisionId,
  plan_digest: planDigest,
});

export const execReadAIProposal = (
  slug: string,
  proposalId: string,
  worktreePath: string,
): Promise<{ body: string }> => invokeFinite('exec_read_ai_proposal', {
  slug,
  proposal_id: proposalId,
  worktree_path: worktreePath,
});

export const execPublish = (
  organizationId: string,
  planId: string,
  repositoryId: string,
  expectedWorkingDigest: string,
  documents: PublishDocumentInput[],
  subPlans: PublishSubPlanInput[],
): Promise<PublishResult> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('exec_publish', {
    organization_id: organizationId,
    plan_id: planId,
    repository_id: repositoryId,
    expected_working_digest: expectedWorkingDigest,
    documents: documents.map((doc) => ({
      logical_path: doc.logicalPath,
      kind: doc.kind,
      exec_task_id: doc.execTaskId ?? null,
      body: doc.body,
    })),
    sub_plans: subPlans.map((sub) => ({
      exec_task_id: sub.execTaskId,
      title: sub.title,
      position: sub.position,
      kind: sub.kind,
    })),
  });

export const execReindex = (
  organizationId: string,
  planId: string,
): Promise<PublishResult> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('exec_reindex', {
    organization_id: organizationId,
    plan_id: planId,
  });

export const execIngest = (
  organizationId: string,
  planId: string,
  slug: string,
  worktreePath: string,
): Promise<IngestResult> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('exec_ingest', {
    organization_id: organizationId,
    plan_id: planId,
    slug,
    worktree_path: worktreePath,
  });

/** Open a plan run after clearing a reused worktree's prior declaration. */
export const execPrepareCurrentTask = (
  slug: string,
  worktreePath: string,
): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('exec_prepare_current_task', {
    slug,
    worktree_path: worktreePath,
  });

/** Absence is normal: no agent has declared a current task yet. */
export const execReadCurrentTask = (
  slug: string,
  worktreePath: string,
): Promise<CurrentTaskRead> =>
  isBrowserPreview ? Promise.resolve({ declaration: null, reason: null }) : invokeFinite('exec_read_current_task', {
    slug,
    worktree_path: worktreePath,
  });
