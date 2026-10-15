/** Private QA durations for consecutive intervals of one successful session open. */
export interface SessionOpeningStages {
  readonly setupMs: number;
  readonly nativeOpenMs: number;
  readonly snapshotApplyMs: number;
  readonly replicaCreateMs: number;
  readonly finalizeMs: number;
}

/** Keep reports numeric, complete and independent of caller-owned objects. */
export function copySessionOpeningStages(value: SessionOpeningStages | null | undefined): SessionOpeningStages | null {
  if (!value || typeof value !== 'object') return null;
  const { setupMs, nativeOpenMs, snapshotApplyMs, replicaCreateMs, finalizeMs } = value;
  if (![setupMs, nativeOpenMs, snapshotApplyMs, replicaCreateMs, finalizeMs]
    .every(duration => Number.isFinite(duration) && duration >= 0)) return null;
  return { setupMs, nativeOpenMs, snapshotApplyMs, replicaCreateMs, finalizeMs };
}
