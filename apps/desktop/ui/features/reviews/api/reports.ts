import { invokeFinite } from '../../../platform/tauri/client.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import {
  decodePlanReviews,
  decodeWorkspaceReviews,
  type ReviewReport,
  type WorkspaceReviews,
} from '../model/review-report.js';

/** The reviews written in one chat's workspace, newest first. */
export async function reviewWorkspaceList(repositoryId: string, threadId: string): Promise<WorkspaceReviews> {
  if (isBrowserPreview) return { planFolder: null, reports: [] };
  return decodeWorkspaceReviews(await invokeFinite<unknown>('review_workspace_list', {
    repository_id: repositoryId,
    thread_id: threadId,
  }));
}

/** The reviews that name one plan, newest first. `folder` is a name, never a path. */
export async function reviewPlanList(repositoryId: string, folder: string): Promise<ReviewReport[]> {
  if (isBrowserPreview) return [];
  return decodePlanReviews(await invokeFinite<unknown>('review_plan_list', { repository_id: repositoryId, folder }));
}
