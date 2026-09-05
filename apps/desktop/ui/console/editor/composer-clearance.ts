/**
 * How much room a scrollable workspace surface leaves for the docked composer.
 *
 * The composer floats over the centre pane, so a surface never shrinks to make
 * space: it pads its own scrollable content instead. That keeps the pane full
 * height behind the composer while still letting the final line - the last line
 * of a file, the newest message - scroll clear of it.
 *
 * The transcript, the code editor, and the diff editor all read this one
 * formula so they cannot drift apart, and so all three follow the composer at
 * the same rate while it animates between its collapsed and expanded heights.
 */

/** Gap kept between the final line and the composer's top edge. */
export const SURFACE_BREATHING_ROOM = 16;

/** Padding used when no composer is docked, so content never ends flush. */
export const SURFACE_MIN_BOTTOM_INSET = 24;

/**
 * Bottom padding for a surface's scrollable content.
 *
 * `dockClearance` is the measured composer height plus its gap. A missing or
 * not-yet-measured clearance falls back to the minimum rather than zero, so a
 * surface is never rendered flush against the bottom of the window.
 */
export function surfaceBottomInset(dockClearance: number): number {
  if (!Number.isFinite(dockClearance) || dockClearance <= 0) return SURFACE_MIN_BOTTOM_INSET;
  return Math.max(SURFACE_MIN_BOTTOM_INSET, Math.round(dockClearance) + SURFACE_BREATHING_ROOM);
}
