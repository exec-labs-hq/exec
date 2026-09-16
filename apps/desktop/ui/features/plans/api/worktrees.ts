import type {
  PlanBaseDrift,
  PlanContentDriftResult,
  PlanGitPropagationObservation,
  PlanImplementationWorktreeRecord,
  PlanWorktreeBindingRecord,
  WorktreePlan,
} from '../model/projector.js';
import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import { planCloudUnavailable } from './preview.js';

export const execBindPlanWorktree = (
  planId: string,
  threadId: string,
  worktreePath: string,
): Promise<PlanWorktreeBindingRecord> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('exec_bind_plan_worktree', {
    plan_id: planId,
    thread_id: threadId,
    worktree_path: worktreePath,
  });

export const execGetPlanImplementationWorktree = (
  planId: string,
): Promise<PlanImplementationWorktreeRecord | null> =>
  isBrowserPreview ? Promise.resolve(null) : invokeFinite('exec_get_plan_implementation_worktree', {
    plan_id: planId,
  });

export const execClaimPlanImplementationWorktree = (
  planId: string,
  threadId: string,
  confirmedPlanRevisionId: string,
): Promise<PlanImplementationWorktreeRecord> =>
  isBrowserPreview ? planCloudUnavailable() : invokeFinite('exec_claim_plan_implementation_worktree', {
    plan_id: planId,
    thread_id: threadId,
    confirmed_plan_revision_id: confirmedPlanRevisionId,
  });

export const execPlanBaseDrift = (planId: string): Promise<PlanBaseDrift | null> =>
  isBrowserPreview ? Promise.resolve(null) : invokeFinite('exec_plan_base_drift', { plan_id: planId });

/** Clear an implementation claim only after its workspace is no longer active. */
export const execReleaseUnusablePlanImplementationWorktree = (planId: string): Promise<boolean> =>
  isBrowserPreview ? Promise.resolve(false) : invokeFinite('exec_release_unusable_plan_implementation_worktree', {
    plan_id: planId,
  });

export const execListPlanWorktreeBindings = (): Promise<PlanWorktreeBindingRecord[]> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('exec_list_plan_worktree_bindings');

export const execScanWorktreePlans = (): Promise<WorktreePlan[]> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('exec_scan_worktree_plans');

export const execRecoverPlanWorktreeBindings = (): Promise<PlanWorktreeBindingRecord[]> =>
  isBrowserPreview ? Promise.resolve([]) : invokeFinite('exec_recover_plan_worktree_bindings');

export const execPlanContentDrift = (
  slug: string,
  worktreePath: string,
): Promise<PlanContentDriftResult> =>
  isBrowserPreview ? Promise.resolve({ confirmed: false, contentDrift: false }) : invokeFinite('exec_plan_content_drift', {
    slug,
    worktree_path: worktreePath,
  });

export const execPlanGitPropagation = (
  slug: string,
  worktreePath: string,
): Promise<PlanGitPropagationObservation> =>
  isBrowserPreview
    ? Promise.resolve({
        confirmedBlob: '',
        observedHeadCommit: null,
        committedHere: false,
        shared: false,
        state: 'not_committed',
      })
    : invokeFinite('exec_plan_git_propagation', {
        slug,
        worktree_path: worktreePath,
      });
