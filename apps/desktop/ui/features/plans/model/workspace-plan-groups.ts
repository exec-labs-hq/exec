import type { RemotePlan } from './contracts.js';
import { planMatchesRepository, type RepositoryIdentity } from './repository-match.js';

export type WorkspacePlanGroupStatus = 'in_progress' | 'blocked' | 'review';

export const WORKSPACE_PLAN_GROUPS: ReadonlyArray<{ status: WorkspacePlanGroupStatus; title: string }> = [
  { status: 'in_progress', title: 'In progress' },
  { status: 'blocked', title: 'Blocked' },
  { status: 'review', title: 'Review' },
];

/** Returns every cloud plan that belongs to this local repository. */
export function plansForRepository(
  plans: readonly RemotePlan[],
  repository: RepositoryIdentity | null,
): RemotePlan[] {
  if (!repository) return [];
  return plans.filter((plan) => planMatchesRepository(plan, repository));
}

/** The workspace rail exposes the three live lifecycle groups only. */
export function workspacePlanGroupStatus(
  plan: Pick<RemotePlan, 'status'>,
): WorkspacePlanGroupStatus {
  return plan.status === 'blocked' || plan.status === 'review' ? plan.status : 'in_progress';
}

/** Group workspace-visible plans by lifecycle, newest first inside each group. */
export function groupPlansByLifecycle(
  plans: readonly RemotePlan[],
): Map<WorkspacePlanGroupStatus, RemotePlan[]> {
  const grouped = new Map<WorkspacePlanGroupStatus, RemotePlan[]>(
    WORKSPACE_PLAN_GROUPS.map(({ status }) => [status, []]),
  );
  for (const plan of plans) grouped.get(workspacePlanGroupStatus(plan))?.push(plan);
  for (const rows of grouped.values()) rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return grouped;
}
