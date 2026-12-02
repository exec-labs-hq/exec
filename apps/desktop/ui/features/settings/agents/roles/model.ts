import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';

import type { Role } from '../../../orchestration/public.js';

export const DRAFT_ROLE_ID = '__draft__';

export interface AvailableAgent {
  harnessId: string;
  displayName: string;
  interfaceMode: 'managed' | 'terminal';
  canWriteLessons?: boolean;
}
export const CERTIFIED_MANAGED_WORKER_AGENTS: readonly AvailableAgent[] = [
  { harnessId: 'opencode', displayName: 'OpenCode', interfaceMode: 'managed' },
  { harnessId: 'codex', displayName: 'Codex', interfaceMode: 'managed' },
  { harnessId: 'claude_code', displayName: 'Claude Code', interfaceMode: 'managed' },
  { harnessId: 'pi', displayName: 'Pi', interfaceMode: 'managed' },
  { harnessId: 'copilot', displayName: 'Copilot', interfaceMode: 'managed' },
  { harnessId: 'kimi_code', displayName: 'Kimi Code', interfaceMode: 'managed' },
  { harnessId: 'grok_build', displayName: 'Grok Build', interfaceMode: 'managed' },
  { harnessId: 'antigravity_cli', displayName: 'Antigravity', interfaceMode: 'managed' },
  { harnessId: 'cursor', displayName: 'Cursor', interfaceMode: 'managed' },
  { harnessId: 'muse_code', displayName: 'Muse Code', interfaceMode: 'managed' },
  { harnessId: 'hermes', displayName: 'Hermes', interfaceMode: 'managed' },
  { harnessId: 'omp', displayName: 'OMP', interfaceMode: 'managed' },
];

const PROMOTED_CURATED_TERMINAL_TO_MANAGED: Readonly<Record<string, string>> = {
  antigravity: 'antigravity_cli', antigravity_cli: 'antigravity_cli', copilot: 'copilot', kimi_code: 'kimi_code',
  grok_build: 'grok_build', cursor: 'cursor', muse_code: 'muse_code', hermes: 'hermes',
};

export function promotedManagedHarnessId(interfaceMode: string, harnessId: string): string | null {
  if (interfaceMode !== 'terminal' && !harnessId.startsWith('terminal:curated:')) return null;
  return PROMOTED_CURATED_TERMINAL_TO_MANAGED[harnessId.replace(/^terminal:curated:/, '')] ?? null;
}
export function normalizeRoleCandidate<T extends { interfaceMode: 'managed' | 'terminal'; harnessId: string }>(
  candidate: T,
  agents?: readonly AvailableAgent[],
): T {
  if (agents?.some((agent) => agent.harnessId === candidate.harnessId && agent.interfaceMode === candidate.interfaceMode)) {
    return candidate;
  }
  const promoted = promotedManagedHarnessId(candidate.interfaceMode, candidate.harnessId);
  if (!promoted) return candidate;
  return { ...candidate, interfaceMode: 'managed', harnessId: promoted };
}

export function availableWorkerAgents(
  inventory?: readonly HarnessInventoryItem[],
  terminalAgents: readonly TerminalAgentCatalogItem[] = [],
): AvailableAgent[] {
  const managed: AvailableAgent[] = inventory === undefined
    ? CERTIFIED_MANAGED_WORKER_AGENTS.map((agent) => ({ ...agent }))
    : inventory.filter((item) => item.enabled === true).map((item) => ({
      harnessId: item.harnessId, displayName: item.displayName, interfaceMode: 'managed' as const,
    }));
  const terminal = terminalAgents.filter((item) => item.enabled === true).map((item) => ({
    harnessId: item.id, displayName: item.displayName, interfaceMode: 'terminal' as const, canWriteLessons: item.canWriteLessons,
  }));
  return [...managed, ...terminal];
}
/** Converts a durable terminal id into readable fallback copy when its catalog is unavailable. */
export function workerAgentName(harnessId: string, agents: readonly AvailableAgent[]): string {
  const known = agents.find((agent) => agent.harnessId === harnessId);
  if (known) return known.displayName;
  const curated = harnessId.match(/^terminal:curated:([a-z0-9_]+)$/);
  if (!curated) return harnessId;
  const curatedId = curated[1];
  if (!curatedId) return harnessId;
  return curatedId.split('_').map((part) => part.slice(0, 1).toUpperCase() + part.slice(1)).join(' ');
}

/** Terminal routes do not expose a selectable model. Keep the durable ID authoritative for migrated records. */
export function isTerminalWorkerCandidate(candidate: Pick<{ interfaceMode: string; harnessId: string }, 'interfaceMode' | 'harnessId'>): boolean {
  return candidate.interfaceMode === 'terminal' || candidate.harnessId.startsWith('terminal:');
}

export function sortRoles(a: Role, b: Role): number {
  if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
  return a.builtIn ? 0 : a.name.localeCompare(b.name);
}

export function roleErrorMessage(_error: unknown, fallback: string): string {
  return fallback;
}

export {
  READ_ONLY_ENFORCING_HARNESSES, candidatesMatch, createFallbackCandidate, filterCompatibleAgents,
  hasAvailableCompatibleCandidate, hasDuplicateFallback, hasIncompatibleCandidate,
  removeCandidateSafely, reorderCandidates, roleRouteError,
} from './route-capability.js';
