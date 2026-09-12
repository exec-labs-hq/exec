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
import type { RemotePlan } from "../../shared/plan-types.js";
import { normalizeRemote } from "./plan-identity.js";
import { planDisplayStatus } from "./plan-ui.js";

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
 * Backlog and planning are folded into In progress, matching the rest of the
 * product. Completed plans are omitted by the caller, except for an already
 * open plan that must remain reachable until its tab is closed.
 */
export type WorkspacePlanGroupStatus = "in_progress" | "blocked" | "review";

export const WORKSPACE_PLAN_GROUPS: ReadonlyArray<{ status: WorkspacePlanGroupStatus; title: string }> = [
  { status: "in_progress", title: "In progress" },
  { status: "blocked", title: "Blocked" },
  { status: "review", title: "Review" },
];

/**
 * The workspace surface is intentionally limited to the three live work
 * groups. Compatible backlog and planning values share In progress, just as
 * they do everywhere else in the product. An active plan is rendered once in
 * its group rather than in a separate pinned region above the selectors.
 */
export function workspacePlanGroupStatus(
  plan: Pick<RemotePlan, "status">,
): WorkspacePlanGroupStatus {
  const status = planDisplayStatus(plan.status);
  if (status === "blocked" || status === "review") return status;
  return "in_progress";
}

/** Group workspace-visible plans by lifecycle, newest first inside each group. */
export function groupPlansByLifecycle(
  plans: readonly RemotePlan[],
): Map<WorkspacePlanGroupStatus, RemotePlan[]> {
  const grouped = new Map<WorkspacePlanGroupStatus, RemotePlan[]>(
    WORKSPACE_PLAN_GROUPS.map(({ status }) => [status, []]),
  );
  for (const plan of plans) {
    grouped.get(workspacePlanGroupStatus(plan))?.push(plan);
  }
  for (const rows of grouped.values()) {
    rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  return grouped;
}
