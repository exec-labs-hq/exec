import type { MemorySettingsPatch, MemoryWriterRouteCandidate } from '../../memory/public.js';
import type { AvailableAgent } from '../agents/public.js';

export const DEFAULT_WRITER_HARNESS = 'pi';

export function hasDuplicateFallback(
  candidates: readonly Pick<MemoryWriterRouteCandidate, 'interface_mode' | 'harness_id' | 'model_id'>[],
): boolean {
  if (candidates.length < 2) return false;
  const [first, second] = candidates;
  if (!first || !second) return false;
  return first.interface_mode === second.interface_mode
    && first.harness_id === second.harness_id
    && (first.model_id ?? '') === (second.model_id ?? '');
}

/** Managed agents always can; a terminal agent only with a reviewed one-shot mode. */
export function canWriteLessons(agent: Pick<AvailableAgent, 'canWriteLessons'>): boolean {
  return agent.canWriteLessons !== false;
}

/**
 * Whether a chosen agent may be saved. A terminal agent that the loaded catalog
 * no longer lists was removed or turned off, so saving it would only fail later
 * when a lesson is written. Before the catalog loads nothing is known, so the
 * route is not blocked.
 */
export function canSaveAgent(
  candidate: MemoryWriterRouteCandidate,
  agents: readonly AvailableAgent[],
  catalogLoaded: boolean,
): boolean {
  const agent = agents.find((entry) => entry.harnessId === candidate.harness_id);
  if (agent) return canWriteLessons(agent);
  return !(catalogLoaded && candidate.interface_mode === 'terminal');
}

export function createFallbackCandidate(
  primary: MemoryWriterRouteCandidate | undefined,
  agents: readonly AvailableAgent[],
): MemoryWriterRouteCandidate {
  const alternate = agents.find(
    (agent) => agent.harnessId !== primary?.harness_id && canWriteLessons(agent),
  );
  const targetHarness = alternate?.harnessId ?? primary?.harness_id ?? DEFAULT_WRITER_HARNESS;
  return {
    interface_mode: alternate?.interfaceMode ?? primary?.interface_mode ?? 'managed',
    harness_id: targetHarness,
    model_id: null,
    model_effort: null,
  };
}

export function reorderCandidates(
  candidates: readonly MemoryWriterRouteCandidate[],
  fromIndex: number,
  toIndex: number,
): MemoryWriterRouteCandidate[] {
  if (fromIndex < 0 || fromIndex >= candidates.length || toIndex < 0 || toIndex >= candidates.length) {
    return [...candidates];
  }
  const result = [...candidates];
  const [removed] = result.splice(fromIndex, 1);
  if (removed) {
    result.splice(toIndex, 0, removed);
  }
  return result;
}

export function removeCandidateSafely(
  candidates: readonly MemoryWriterRouteCandidate[],
  index: number,
): MemoryWriterRouteCandidate[] {
  if (candidates.length <= 1) return [...candidates];
  return candidates.filter((_, i) => i !== index);
}

export function lessonWriterPatch(candidates: MemoryWriterRouteCandidate[]): MemorySettingsPatch {
  return {
    writer_route: {
      candidates: candidates.map((c) => ({
        interface_mode: c.interface_mode ?? 'managed',
        harness_id: c.harness_id,
        model_id: c.model_id ?? null,
        model_effort: c.model_effort ?? null,
      })),
    },
  };
}
