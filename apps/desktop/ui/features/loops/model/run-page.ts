import type { LoopRun } from './contracts.js';

/** Keeps cursor-page rows stable when the next page overlaps the prior one. */
export function appendRunPage(existing: readonly LoopRun[], next: readonly LoopRun[]): LoopRun[] {
  const seen = new Set(existing.map((run) => run.id));
  return [...existing, ...next.filter((run) => !seen.has(run.id))];
}
