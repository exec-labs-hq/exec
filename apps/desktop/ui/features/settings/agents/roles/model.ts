import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';

import type { Role, RoleCandidate } from '../../../orchestration/public.js';

export const DRAFT_ROLE_ID = '__draft__';

export interface AvailableAgent {
  harnessId: string;
  displayName: string;
  interfaceMode: 'managed' | 'terminal';
  /**
   * Whether this agent can answer one prompt and exit, which the Memory lesson
   * writer needs. Absent means it can: every managed agent can.
   */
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
  antigravity: 'antigravity_cli',
  antigravity_cli: 'antigravity_cli',
  copilot: 'copilot',
  kimi_code: 'kimi_code',
  grok_build: 'grok_build',
  cursor: 'cursor',
  muse_code: 'muse_code',
  hermes: 'hermes',
};

/** Promotes pre-upgrade curated terminal IDs to their canonical Managed Chat Agent IDs. */
export function promotedManagedHarnessId(interfaceMode: string, harnessId: string): string | null {
  if (interfaceMode !== 'terminal' && !harnessId.startsWith('terminal:curated:')) return null;
  const short = harnessId.replace(/^terminal:curated:/, '');
  return PROMOTED_CURATED_TERMINAL_TO_MANAGED[short] ?? null;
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

/**
 * Filter available worker agents matching the Settings enablement state:
 * offers all managed and terminal harnesses that are enabled in Settings.
 */
export function availableWorkerAgents(
  inventory?: readonly HarnessInventoryItem[],
  terminalAgents: readonly TerminalAgentCatalogItem[] = [],
): AvailableAgent[] {
  const managed: AvailableAgent[] = inventory === undefined
    ? CERTIFIED_MANAGED_WORKER_AGENTS.map((agent) => ({ ...agent }))
    : inventory
      .filter((item) => item.enabled === true)
      .map((item) => ({
        harnessId: item.harnessId,
        displayName: item.displayName,
        interfaceMode: 'managed' as const,
      }));
  const terminal = terminalAgents
    .filter((item) => item.enabled === true)
    .map((item) => ({
      harnessId: item.id,
      displayName: item.displayName,
      interfaceMode: 'terminal' as const,
      canWriteLessons: item.canWriteLessons,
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

/** Strictly prevents deleting the primary coding agent. A role must retain at least one candidate. */
export function removeCandidateSafely<T extends { position: number }>(candidates: readonly T[], index: number): T[] {
  if (candidates.length <= 1) return [...candidates];
  return candidates
    .filter((_, i) => i !== index)
    .map((candidate, position) => ({ ...candidate, position }));
}

/** Creates a fallback candidate choosing an alternative available coding agent to avoid duplicate fallback errors. */
export function createFallbackCandidate(
  primary: RoleCandidate | undefined,
  agents: readonly AvailableAgent[],
  position = 1,
): RoleCandidate {
  const defaultAgent = CERTIFIED_MANAGED_WORKER_AGENTS[0]!;
  const base = primary ?? {
    interfaceMode: defaultAgent.interfaceMode,
    harnessId: defaultAgent.harnessId,
    modelId: null,
    modelEffort: null,
    position: 0,
  };
  const alternate = agents.find((agent) => agent.harnessId !== base.harnessId) ?? base;
  return {
    position,
    interfaceMode: alternate.interfaceMode,
    harnessId: alternate.harnessId,
    modelId: null,
    modelEffort: null,
  };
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
