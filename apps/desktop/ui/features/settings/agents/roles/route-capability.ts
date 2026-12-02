import type { MutationCapability, Role, RoleCandidate } from '../../../orchestration/public.js';
import { CERTIFIED_MANAGED_WORKER_AGENTS, normalizeRoleCandidate, type AvailableAgent } from './model.js';

export const READ_ONLY_ENFORCING_HARNESSES: ReadonlySet<string> = new Set([
  'codex', 'claude_code', 'pi', 'copilot', 'kimi_code', 'antigravity_cli', 'muse_code', 'omp',
]);
export function filterCompatibleAgents(
  agents: readonly AvailableAgent[],
  mutationCapability: MutationCapability,
): AvailableAgent[] {
  if (mutationCapability !== 'read_only') return [...agents];
  return agents.filter(
    (agent) => agent.interfaceMode === 'managed' && READ_ONLY_ENFORCING_HARNESSES.has(agent.harnessId),
  );
}

export function hasIncompatibleCandidate(
  candidates: readonly Pick<RoleCandidate, 'interfaceMode' | 'harnessId'>[],
  mutationCapability: MutationCapability,
): boolean {
  if (mutationCapability !== 'read_only') return false;
  return candidates.some(
    (candidate) => candidate.interfaceMode !== 'managed' || !READ_ONLY_ENFORCING_HARNESSES.has(candidate.harnessId),
  );
}

export function hasAvailableCompatibleCandidate(
  role: Pick<Role, 'candidates' | 'mutationCapability'>,
  agents: readonly AvailableAgent[],
): boolean {
  const compatible = filterCompatibleAgents(agents, role.mutationCapability);
  return role.candidates.some((raw) => {
    const candidate = normalizeRoleCandidate(raw, agents);
    return compatible.some(
      (agent) => agent.harnessId === candidate.harnessId && agent.interfaceMode === candidate.interfaceMode,
    );
  });
}

export function candidatesMatch(
  left: readonly Pick<RoleCandidate, 'interfaceMode' | 'harnessId' | 'modelId' | 'modelEffort'>[],
  right: readonly Pick<RoleCandidate, 'interfaceMode' | 'harnessId' | 'modelId' | 'modelEffort'>[],
): boolean {
  return left.length === right.length && left.every((candidate, index) => {
    const other = right[index];
    return other !== undefined
      && candidate.interfaceMode === other.interfaceMode
      && candidate.harnessId === other.harnessId
      && (candidate.modelId ?? null) === (other.modelId ?? null)
      && (candidate.modelEffort ?? null) === (other.modelEffort ?? null);
  });
}

export function hasDuplicateFallback(candidates: readonly Pick<RoleCandidate, 'interfaceMode' | 'harnessId' | 'modelId'>[]): boolean {
  if (candidates.length !== 2) return false;
  const [primary, fallback] = candidates;
  return primary !== undefined && fallback !== undefined
    && primary.interfaceMode === fallback.interfaceMode
    && primary.harnessId === fallback.harnessId
    && primary.modelId === fallback.modelId;
}

export function roleRouteError(
  candidates: readonly RoleCandidate[],
  mutationCapability: MutationCapability,
  emptyMessage: string,
  overflowMessage: string,
): string | null {
  if (candidates.length === 0) return emptyMessage;
  if (candidates.length > 2) return overflowMessage;
  if (hasIncompatibleCandidate(candidates, mutationCapability)) {
    return 'Read-only roles require a managed coding agent that enforces read-only access.';
  }
  if (hasDuplicateFallback(candidates)) return 'Choose a different coding agent or model for the fallback.';
  return null;
}

export function reorderCandidates<T extends { position: number }>(candidates: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= candidates.length || to < 0 || to >= candidates.length || from === to) return [...candidates];
  const reordered = [...candidates];
  const [candidate] = reordered.splice(from, 1);
  if (!candidate) return reordered;
  reordered.splice(to, 0, candidate);
  return reordered.map((item, position) => ({ ...item, position }));
}

export function removeCandidateSafely<T extends { position: number }>(candidates: readonly T[], index: number): T[] {
  if (candidates.length <= 1) return [...candidates];
  return candidates.filter((_, i) => i !== index).map((candidate, position) => ({ ...candidate, position }));
}

export function createFallbackCandidate(primary: RoleCandidate | undefined, agents: readonly AvailableAgent[], position = 1): RoleCandidate {
  const selected = agents.find((agent) => agent.harnessId !== primary?.harnessId) ?? primary ?? CERTIFIED_MANAGED_WORKER_AGENTS[0]!;
  return { position, interfaceMode: selected.interfaceMode, harnessId: selected.harnessId, modelId: null, modelEffort: null };
}
