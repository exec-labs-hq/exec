const MIN_BOTTOM_INSET = 24;
const BREATHING_ROOM = 16;

/** Keeps editor content clear of the docked composer in its owning pane. */
export function surfaceBottomInset(dockClearance: number): number {
  if (!Number.isFinite(dockClearance) || dockClearance <= 0) return MIN_BOTTOM_INSET;
  return Math.max(MIN_BOTTOM_INSET, Math.round(dockClearance) + BREATHING_ROOM);
}
