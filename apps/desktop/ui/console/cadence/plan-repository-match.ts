/**
 * Which cloud plans belong to a repository open on this machine.
 *
 * A plan is a repository-level fact. It is written, reviewed, and confirmed
 * against a codebase, and it stays that plan whether nobody has started it,
 * one worktree is implementing it, or three people have implemented it on
 * their own machines. Scoping a view of plans to a single worktree describes
 * this device's history, not the work.
 *
 * The match is by canonical remote when there is one, because that is the only
 * identifier two machines can agree on. A purely local repository has no such
 * identifier, so it falls back to name, which is the best available and is why
 * two local repositories with the same name cannot be told apart.
 */
import type { RemotePlan, PlanStatus } from "../../shared/plan-types.js";
import { normalizeRemote } from "./plan-identity.js";

/** The repository facts the match needs, so callers can pass a row or a record. */
export interface RepositoryIdentity {
  name: string;
  remoteUrl?: string | null;
}

export function planMatchesRepository(
  plan: Pick<RemotePlan, "canonicalRemote" | "repositoryOrigin" | "repositoryName">,
  repository: RepositoryIdentity,
): boolean {
  const identity = normalizeRemote(repository.remoteUrl);
  if (plan.canonicalRemote) return identity.canonicalRemote === plan.canonicalRemote;
  return (
    plan.repositoryOrigin === "local"
    && identity.origin === "local"
    && repository.name === plan.repositoryName
  );
}

export function plansForRepository(
  plans: readonly RemotePlan[],
  repository: RepositoryIdentity | null,
): RemotePlan[] {
  if (!repository) return [];
  return plans.filter((plan) => planMatchesRepository(plan, repository));
}

/**
 * The lifecycle groups the workspace rail shows.
 *
 * In progress leads and is the group open by default, because it is the answer
 * to the question this rail is opened to ask. Blocked and Review follow: both
 * are exceptions, and an exception belongs under the normal case rather than
 * above it.
 *
 * `backlog`, `planning`, and `done` are deliberately absent. This rail is for
 * work that is live in the repository you are standing in, and a plan nobody
 * has started or everybody has finished is not that.
 */
export const WORKSPACE_PLAN_GROUPS: ReadonlyArray<{ status: PlanStatus; title: string }> = [
  { status: "in_progress", title: "In progress" },
  { status: "blocked", title: "Blocked" },
  { status: "review", title: "Review" },
];

/**
 * Group a repository's plans by lifecycle, newest first inside each group.
 *
 * `exclude` drops the plan already pinned at the top of the rail, so the same
 * plan is never offered twice in one column.
 */
export function groupPlansByLifecycle(
  plans: readonly RemotePlan[],
  exclude: string | null,
): Map<PlanStatus, RemotePlan[]> {
  const grouped = new Map<PlanStatus, RemotePlan[]>(
    WORKSPACE_PLAN_GROUPS.map(({ status }) => [status, []]),
  );
  for (const plan of plans) {
    if (plan.id === exclude) continue;
    grouped.get(plan.status)?.push(plan);
  }
  for (const rows of grouped.values()) {
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  return grouped;
}
