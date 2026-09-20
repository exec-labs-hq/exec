import type {
  PlanContentDriftResult,
  PlanGitPropagationObservation,
} from '../model/projector.js';
import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import { planCloudUnavailable } from './preview.js';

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
