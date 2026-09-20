import type { LoopView } from './contracts.js';

/** The authoritative Loops index can be loading, ready, or unavailable. */
export type LoopsStatus = 'loading' | 'ready' | 'error';

export interface LoopsContextValue {
  loops: LoopView[];
  status: LoopsStatus;
  refresh: () => Promise<void>;
}
