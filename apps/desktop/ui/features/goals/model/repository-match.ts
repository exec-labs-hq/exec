import type { RemotePlan } from "./contracts.js";
import { normalizeRemote } from "./identity.js";

/** The repository facts needed to match a portable plan to local storage. */
export interface RepositoryIdentity {
  name: string;
  remoteUrl?: string | null;
}

/**
 * Match by canonical remote when available, otherwise by local-only name.
 * This retains the deliberate local-repository fallback for offline projects.
 */
export function planMatchesRepository(
  plan: Pick<RemotePlan, "canonicalRemote" | "repositoryOrigin" | "repositoryName">,
  repository: RepositoryIdentity,
): boolean {
  const identity = normalizeRemote(repository.remoteUrl);
  if (plan.canonicalRemote) return identity.canonicalRemote === plan.canonicalRemote;
  return plan.repositoryOrigin === "local"
    && identity.origin === "local"
    && repository.name === plan.repositoryName;
}
