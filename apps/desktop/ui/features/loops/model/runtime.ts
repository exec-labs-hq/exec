import type { LoopView, LoopWorkspaceEntry } from './contracts.js';

/** The authoritative Loops index can be loading, ready, or unavailable. */
export type LoopsStatus = 'loading' | 'ready' | 'error';

export interface LoopsContextValue {
  loops: LoopView[];
  /** Run-backed workspaces keyed by thread id for the Project tree. */
  workspaces: Map<string, LoopWorkspaceEntry>;
  status: LoopsStatus;
  refresh: () => Promise<void>;
}
