export interface AnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
  width: number;
}

export interface ViewportBounds {
  innerWidth: number;
  innerHeight: number;
}

export interface MenuPlacementResult {
  left: number;
  top: number;
  maxHeight: number;
  flippedUpward: boolean;
  visible: boolean;
}

export const MENU_DEFAULT_WIDTH = 256;
export const MENU_ESTIMATED_HEIGHT = 260;
export const MENU_VIEWPORT_MARGIN = 8;
export const MENU_MIN_HEIGHT = 120;
export const MENU_MAX_HEIGHT = 280;
export const MENU_GAP = 4;

/**
 * Computes deterministic placement for a floating popover relative to an anchor,
 * taking into account bottom dock insets (composer clearance) and viewport boundaries.
 * Guarantees the popover never overlaps the anchor button in any placement orientation.
 */
export function computeMenuPlacement(
  anchorRect: AnchorRect,
  viewport: ViewportBounds,
  bottomInset: number = 0,
  menuHeight: number = MENU_ESTIMATED_HEIGHT,
  menuWidth: number = MENU_DEFAULT_WIDTH,
  margin: number = MENU_VIEWPORT_MARGIN,
): MenuPlacementResult {
  // If the anchor has scrolled entirely outside the viewport, hide the menu
  if (anchorRect.bottom < 0 || anchorRect.top > viewport.innerHeight) {
    return {
      left: 0,
      top: 0,
      maxHeight: 0,
      flippedUpward: false,
      visible: false,
    };
  }

  const effectiveBottomBound = viewport.innerHeight - bottomInset - margin;
  const spaceBelow = effectiveBottomBound - (anchorRect.bottom + MENU_GAP);
  const spaceAbove = (anchorRect.top - MENU_GAP) - margin;

  const canFitDownward = spaceBelow >= MENU_MIN_HEIGHT;
  const canFitUpward = spaceAbove >= MENU_MIN_HEIGHT;

  // If neither direction can fit MENU_MIN_HEIGHT without overlapping or overflowing bounds, dismiss
  if (!canFitDownward && !canFitUpward) {
    return {
      left: 0,
      top: 0,
      maxHeight: 0,
      flippedUpward: false,
      visible: false,
    };
  }

  // Flip upward if upward fits and either downward does not fit or downward is constrained
  const flippedUpward = canFitUpward && (!canFitDownward || (spaceBelow < menuHeight && spaceAbove > spaceBelow));

  let top: number;
  let maxHeight: number;

  if (flippedUpward) {
    const availableAbove = spaceAbove;
    maxHeight = Math.min(MENU_MAX_HEIGHT, availableAbove, Math.max(MENU_MIN_HEIGHT, menuHeight));
    top = (anchorRect.top - MENU_GAP) - maxHeight;
  } else {
    top = anchorRect.bottom + MENU_GAP;
    maxHeight = Math.min(MENU_MAX_HEIGHT, spaceBelow);
  }

  // Right-align by default with the anchor right edge
  let left = anchorRect.right - menuWidth;
  if (left < margin) {
    left = Math.max(margin, anchorRect.left);
  }
  if (left + menuWidth + margin > viewport.innerWidth) {
    left = Math.max(margin, viewport.innerWidth - menuWidth - margin);
  }

  return {
    left,
    top,
    maxHeight,
    flippedUpward,
    visible: true,
  };
}
