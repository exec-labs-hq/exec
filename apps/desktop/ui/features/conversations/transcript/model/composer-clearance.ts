/** Gap kept between the final line and the docked composer's top edge. */
export const SURFACE_BREATHING_ROOM = 16;

/** Padding used before a docked composer is measured. */
export const SURFACE_MIN_BOTTOM_INSET = 24;

/** Calculates the shared scroll clearance for docked workspace composers. */
export function surfaceBottomInset(dockClearance: number): number {
  if (!Number.isFinite(dockClearance) || dockClearance <= 0) return SURFACE_MIN_BOTTOM_INSET;
  return Math.max(SURFACE_MIN_BOTTOM_INSET, Math.round(dockClearance) + SURFACE_BREATHING_ROOM);
}
