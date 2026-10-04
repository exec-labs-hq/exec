import { usePolledQuery, type PolledQuery } from '../../../components/hooks/use-polled-query.js';
import { reviewPlanList, reviewWorkspaceList } from '../api/reports.js';
import type { ReviewReport, WorkspaceReviews } from '../model/review-report.js';

/** Review files change on disk with no event, so the lists re-read on a timer. */
export const REVIEW_POLL_MS = 5000;

/** The reviews written in one chat's workspace. Null ids load nothing. */
export function useWorkspaceReviews(
  repositoryId: string | null,
  threadId: string | null,
): PolledQuery<WorkspaceReviews> {
  const key = repositoryId !== null && threadId !== null ? `${repositoryId}\u0000${threadId}` : null;
  return usePolledQuery(key, () => reviewWorkspaceList(repositoryId!, threadId!), REVIEW_POLL_MS);
}

/** The reviews that name one plan. */
export function usePlanReviews(repositoryId: string, folder: string): PolledQuery<ReviewReport[]> {
  return usePolledQuery(`${repositoryId}\u0000${folder}`, () => reviewPlanList(repositoryId, folder), REVIEW_POLL_MS);
}
