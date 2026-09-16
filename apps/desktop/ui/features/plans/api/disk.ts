import type { WorkingPlanReadResult, WorkingPlanWriteResult } from '../model/projector.js';
import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import { planCloudUnavailable } from './preview.js';

export const execReadPlan = (planId: string): Promise<WorkingPlanReadResult> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('exec_read_plan', { plan_id: planId });

export const execWritePlan = (
  planId: string,
  body: string,
  expectedDigest: string | null,
): Promise<WorkingPlanWriteResult> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('exec_write_plan', {
    plan_id: planId,
    body,
    expected_digest: expectedDigest,
  });

/** Write the generated notes beside a plan, or remove them when the body is empty. */
export const execWritePlanNotes = (
  slug: string,
  worktreePath: string,
  body: string,
): Promise<void> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('exec_write_plan_notes', {
    slug,
    worktree_path: worktreePath,
    body,
  });

/** Materialize a revision-keyed, isolated implementation snapshot. */
export const execMaterializePlanImplementationSnapshot = (
  planId: string,
  slug: string,
  planRevisionId: string,
  worktreePath: string,
  body: string,
): Promise<void> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('exec_materialize_plan_implementation_snapshot', {
    plan_id: planId,
    slug,
    plan_revision_id: planRevisionId,
    worktree_path: worktreePath,
    body,
  });
