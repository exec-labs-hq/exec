import type { RemotePlan } from '../../model/contracts.js';
import { planLaneStatus, type PlanDisplayStatus } from '../../model/status.js';

export interface PlanListGroup {
  repository: string;
  plans: readonly RemotePlan[];
}

// The List groups by repository, then keeps lifecycle order inside each group.
// The Board owns lifecycle as its primary grouping, so the two views remain
// useful for different retrieval tasks.
const STATUS_ORDER: Record<PlanDisplayStatus, number> = {
  draft: 0,
  in_progress: 1,
  review: 2,
  blocked: 3,
  done: 4,
};

export function groupPlansForList(
  plans: readonly RemotePlan[],
  query: string,
): readonly PlanListGroup[] {
  const term = query.trim().toLowerCase();
  const matching = term
    ? plans.filter(
      (plan) => plan.title.toLowerCase().includes(term)
        || plan.repositoryName.toLowerCase().includes(term),
    )
    : plans;
  const byRepository = new Map<string, RemotePlan[]>();
  for (const plan of matching) {
    const repository = plan.repositoryName || plan.canonicalRemote || 'Repository';
    const rows = byRepository.get(repository) ?? [];
    rows.push(plan);
    byRepository.set(repository, rows);
  }
  return [...byRepository.entries()]
    .map(([repository, rows]) => ({
      repository,
      plans: rows.sort(
        (left, right) => STATUS_ORDER[planLaneStatus(left)] - STATUS_ORDER[planLaneStatus(right)]
          || Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
      ),
    }))
    .sort((left, right) => left.repository.localeCompare(right.repository));
}
