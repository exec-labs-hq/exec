import type { MemorySettingsPatch, MemoryWriterRouteCandidate } from '../../memory/public.js';
import type { AvailableAgent } from '../agents/public.js';

export const DEFAULT_WRITER_HARNESS = 'opencode';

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

export function createFallbackCandidate(
  primary: MemoryWriterRouteCandidate | undefined,
  agents: readonly AvailableAgent[],
): MemoryWriterRouteCandidate {
  const alternate = agents.find((agent) => agent.harnessId !== primary?.harness_id);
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
