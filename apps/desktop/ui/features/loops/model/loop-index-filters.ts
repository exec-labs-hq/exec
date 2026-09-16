import { loopDisplayState, type LoopDisplayState } from './loop-activity.js';
import type { LoopType, LoopView } from './contracts.js';

export type LoopStateFilter = 'all' | LoopDisplayState;
export type LoopTypeFilter = 'all' | LoopType;

export const LOOP_STATE_FILTERS: Array<{ id: LoopStateFilter; label: string }> = [
  { id: 'all', label: 'All states' },
  { id: 'active', label: 'Active' },
  { id: 'needs-attention', label: 'Needs attention' },
  { id: 'paused', label: 'Paused' },
];

/** Project selector options come only from Loop data, never stale workspace state. */
export function loopProjectOptions(loops: LoopView[]): Array<{ value: string; label: string }> {
  const named = new Map<string, string>();
  for (const loop of loops) named.set(loop.projectId, loop.projectName);
  return [...named]
    .map(([value, label]) => ({ value, label }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

export function loopStateCounts(loops: LoopView[]): Record<LoopStateFilter, number> {
  const tally: Record<LoopStateFilter, number> = {
    all: loops.length,
    active: 0,
    'needs-attention': 0,
    paused: 0,
  };
  for (const loop of loops) tally[loopDisplayState(loop)] += 1;
  return tally;
}

export function loopTypeCounts(loops: LoopView[]): Record<LoopType, number> {
  const tally: Record<LoopType, number> = { goal: 0, scheduled: 0 };
  for (const loop of loops) tally[loop.type] += 1;
  return tally;
}

/** Applies index filters without changing the order delivered by the authoritative list. */
export function visibleLoops({
  loops,
  query,
  state,
  type,
}: {
  loops: LoopView[];
  query: string;
  state: LoopStateFilter;
  type: LoopTypeFilter;
}): LoopView[] {
  const term = query.trim().toLowerCase();
  return loops.filter((loop) => {
    if (state !== 'all' && loopDisplayState(loop) !== state) return false;
    if (type !== 'all' && loop.type !== type) return false;
    if (!term) return true;
    return (
      loop.name.toLowerCase().includes(term) ||
      loop.projectName.toLowerCase().includes(term) ||
      loop.objective.toLowerCase().includes(term)
    );
  });
}
