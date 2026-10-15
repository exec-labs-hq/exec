import type { CanvasAgent, CanvasAgentPhase, CanvasAgentResult } from './contracts.js';

export type CanvasAgentState = CanvasAgent['state'];

export const EMPTY_CANVAS_AGENT_STATE: CanvasAgentState = { run: null, results: {}, notice: null };

/** Results of closed tabs are never retained, and no more than this many are. */
export const MAX_RESULTS = 64;

/** A worktree change waits only this long before it honestly refuses. */
export const SETTLE_TIMEOUT_MS = 20_000;

/** Settling and blocked runs are already closing or waiting on a person. */
export const canStopCanvasRun = (phase: CanvasAgentPhase): boolean =>
  phase !== 'settling' && phase !== 'blocked';

/** Replace this tab's result, keeping a bounded set of results for tabs that are still open. */
export function retainResults(
  results: Readonly<Record<string, CanvasAgentResult>>,
  isOpen: (tabId: string) => boolean,
  next: CanvasAgentResult,
): Record<string, CanvasAgentResult> {
  const kept = Object.entries(results)
    .filter(([tabId]) => tabId !== next.tabId && isOpen(tabId))
    .slice(-(MAX_RESULTS - 1));
  return { ...Object.fromEntries(kept), [next.tabId]: next };
}
