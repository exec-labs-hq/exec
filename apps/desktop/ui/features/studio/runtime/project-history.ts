import type { StudioHistoryState } from '../model/project-view.js';

export const EMPTY_HISTORY: StudioHistoryState = {
  revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null,
};

/** Revision comparison belongs to one captured authoritative open lifetime. */
export function createProjectHistory(getEpoch: () => number, publish: (history: StudioHistoryState) => void) {
  let epoch = getEpoch();
  let seeded = false;
  let candidate: StudioHistoryState | null = null;

  return {
    begin(nextEpoch: number): void {
      epoch = nextEpoch;
      seeded = false;
      candidate = null;
    },
    accept(history: StudioHistoryState, capturedEpoch: number): void {
      if (capturedEpoch !== epoch || capturedEpoch !== getEpoch()) return;
      if (candidate && history.revision <= candidate.revision) return;
      candidate = history;
      if (seeded) publish(history);
    },
    seed(history: StudioHistoryState, capturedEpoch: number): void {
      if (capturedEpoch !== epoch || capturedEpoch !== getEpoch()) return;
      if (!candidate || history.revision > candidate.revision) candidate = history;
      seeded = true;
      publish(candidate);
    },
  };
}
