import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';

import type { Role, RoleCandidate } from '../../../orchestration/public.js';

export const DRAFT_ROLE_ID = '__draft__';

export interface AvailableAgent {
  harnessId: string;
  displayName: string;
  interfaceMode: 'managed' | 'terminal';
}

/**
 * Managed worker launch profiles are deliberately certified, rather than
 * inferred from installation. Keep the Settings picker aligned with that
 * narrow product contract so saved routes cannot offer an agent that launch
 * will immediately reject.
 */
const MANAGED_WORKER_HARNESS_IDS = new Set(['codex', 'pi', 'claude_code', 'opencode']);

export function availableWorkerAgents(
  inventory: readonly HarnessInventoryItem[],
  terminalAgents: readonly TerminalAgentCatalogItem[] = [],
): AvailableAgent[] {
  const managed = inventory
    .filter((item) => item.enabled === true && item.readiness === 'ready')
    .filter((item) => MANAGED_WORKER_HARNESS_IDS.has(item.harnessId))
    .map((item) => ({ harnessId: item.harnessId, displayName: item.displayName, interfaceMode: 'managed' as const }));
  const terminal = terminalAgents
    .filter((item) => item.enabled === true && item.readiness === 'ready')
    .map((item) => ({ harnessId: item.id, displayName: item.displayName, interfaceMode: 'terminal' as const }));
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

/** A fallback must be a genuinely different launch route, never a duplicate retry. */
export function hasDuplicateFallback(candidates: readonly Pick<RoleCandidate, 'interfaceMode' | 'harnessId' | 'modelId'>[]): boolean {
  if (candidates.length !== 2) return false;
  const [primary, fallback] = candidates;
  return primary !== undefined
    && fallback !== undefined
    && primary.interfaceMode === fallback.interfaceMode
    && primary.harnessId === fallback.harnessId
    && primary.modelId === fallback.modelId;
}

/** Returns a newly positioned route while preserving its persisted priority values. */
export function reorderCandidates<T extends { position: number }>(candidates: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= candidates.length || to < 0 || to >= candidates.length || from === to) return [...candidates];
  const reordered = [...candidates];
  const [candidate] = reordered.splice(from, 1);
  if (!candidate) return reordered;
  reordered.splice(to, 0, candidate);
  return reordered.map((item, position) => ({ ...item, position }));
}

export function sortRoles(a: Role, b: Role): number {
  if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
  return a.name.localeCompare(b.name);
}

export function roleErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message: unknown }).message);
    if (message) return message;
  }
  return fallback;
}
