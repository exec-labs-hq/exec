import type { LoopView } from './contracts.js';

/** Project selector options come only from Loop data, never stale workspace state. */
export function loopProjectOptions(loops: LoopView[]): Array<{ value: string; label: string }> {
  const named = new Map<string, string>();
  for (const loop of loops) named.set(loop.projectId, loop.projectName);
  return [...named]
    .map(([value, label]) => ({ value, label }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

/** Applies index filters without changing the order delivered by the authoritative list. */
export function visibleLoops({
  loops,
  query,
}: {
  loops: LoopView[];
  query: string;
}): LoopView[] {
  const term = query.trim().toLowerCase();
  return loops.filter((loop) => {
    if (!term) return true;
    return (
      loop.name.toLowerCase().includes(term) ||
      loop.projectName.toLowerCase().includes(term) ||
      loop.objective.toLowerCase().includes(term)
    );
  });
}
