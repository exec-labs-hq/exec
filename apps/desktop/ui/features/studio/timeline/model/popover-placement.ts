import type { TimelineUiMode } from './timeline-state.js';

export type PopoverPlacement = 'above' | 'below';

/** The dock sits at the bottom edge, so its popovers open over the canvas; the expanded view has the whole pane below its bar. */
export function placementForMode(mode: TimelineUiMode): PopoverPlacement {
  return mode === 'dock' ? 'above' : 'below';
}

/** Vertical offset classes for a popover anchored to the transport bar (the bar is the positioned ancestor). */
export function placementClass(placement: PopoverPlacement): string {
  return placement === 'above' ? 'bottom-full mb-1' : 'top-full mt-1';
}
