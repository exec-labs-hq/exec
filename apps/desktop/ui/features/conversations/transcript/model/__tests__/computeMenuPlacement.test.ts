import { describe, expect, it } from 'vitest';
import {
  computeMenuPlacement,
  MENU_DEFAULT_WIDTH,
  MENU_ESTIMATED_HEIGHT,
  MENU_GAP,
  MENU_MAX_HEIGHT,
  MENU_MIN_HEIGHT,
  type AnchorRect,
  type ViewportBounds,
} from '../computeMenuPlacement.js';

describe('computeMenuPlacement', () => {
  const viewport: ViewportBounds = { innerWidth: 1200, innerHeight: 800 };

  it('places downward when there is ample space below anchor', () => {
    const anchor: AnchorRect = {
      left: 500,
      right: 532,
      top: 100,
      bottom: 132,
      width: 32,
      height: 32,
    };
    const result = computeMenuPlacement(anchor, viewport, 0);

    expect(result.visible).toBe(true);
    expect(result.flippedUpward).toBe(false);
    expect(result.top).toBe(anchor.bottom + MENU_GAP);
    expect(result.left).toBe(anchor.right - MENU_DEFAULT_WIDTH);
    expect(result.maxHeight).toBe(MENU_MAX_HEIGHT);
  });

  it('flips upward when space below is constrained by bottomInset (composer dock clearance)', () => {
    const bottomInset = 160;
    const anchor: AnchorRect = {
      left: 500,
      right: 532,
      top: 550,
      bottom: 582,
      width: 32,
      height: 32,
    };
    const result = computeMenuPlacement(anchor, viewport, bottomInset);

    expect(result.visible).toBe(true);
    expect(result.flippedUpward).toBe(true);
    // Placed strictly above anchor with gap
    expect(result.top + result.maxHeight).toBeLessThanOrEqual(anchor.top - MENU_GAP);
    expect(result.maxHeight).toBeLessThanOrEqual(MENU_MAX_HEIGHT);
  });

  it('strictly never overlaps the anchor button in upward flip case', () => {
    // Anchor top at 180, bottom inset at 550 leaves ~38px below (no room) but 180-8-4=168px above
    const anchor: AnchorRect = {
      left: 300,
      right: 332,
      top: 180,
      bottom: 204,
      width: 32,
      height: 24,
    };
    const result = computeMenuPlacement(anchor, viewport, 550);

    expect(result.visible).toBe(true);
    expect(result.flippedUpward).toBe(true);
    // Menu top must be >= margin (8)
    expect(result.top).toBeGreaterThanOrEqual(8);
    // Menu bottom edge (top + maxHeight) MUST never exceed anchor.top - MENU_GAP
    expect(result.top + result.maxHeight).toBeLessThanOrEqual(anchor.top - MENU_GAP);
  });

  it('returns visible: false when anchor has insufficient room in both directions', () => {
    // anchor.top = 58 leaves 58 - 8 - 4 = 46px above (< MENU_MIN_HEIGHT 120)
    // bottomInset = 650 in 800px window leaves 800 - 650 - 8 = 142px effective bottom bound.
    // With anchor.bottom = 80, space below = 142 - 84 = 58px (< MENU_MIN_HEIGHT 120)
    const anchor: AnchorRect = {
      left: 400,
      right: 432,
      top: 58,
      bottom: 80,
      width: 32,
      height: 22,
    };
    const result = computeMenuPlacement(anchor, viewport, 650);

    expect(result.visible).toBe(false);
  });

  it('stays downward when anchor.top is small (e.g. 58) but ample space exists below', () => {
    const anchor: AnchorRect = {
      left: 400,
      right: 432,
      top: 58,
      bottom: 80,
      width: 32,
      height: 22,
    };
    const result = computeMenuPlacement(anchor, viewport, 0);

    expect(result.visible).toBe(true);
    expect(result.flippedUpward).toBe(false);
    expect(result.top).toBe(anchor.bottom + MENU_GAP);
  });

  it('clamps horizontal position when anchor is near the left edge', () => {
    const anchor: AnchorRect = {
      left: 10,
      right: 42,
      top: 100,
      bottom: 132,
      width: 32,
      height: 32,
    };
    const result = computeMenuPlacement(anchor, viewport, 0);

    expect(result.visible).toBe(true);
    expect(result.left).toBeGreaterThanOrEqual(8);
  });

  it('clamps horizontal position when anchor is near the right edge', () => {
    const anchor: AnchorRect = {
      left: 1180,
      right: 1200,
      top: 100,
      bottom: 132,
      width: 20,
      height: 32,
    };
    const result = computeMenuPlacement(anchor, viewport, 0);

    expect(result.visible).toBe(true);
    expect(result.left + MENU_DEFAULT_WIDTH).toBeLessThanOrEqual(viewport.innerWidth - 8);
  });

  it('hides when the anchor is scrolled outside the viewport', () => {
    const offscreenAnchor: AnchorRect = {
      left: 500,
      right: 532,
      top: -50,
      bottom: -18,
      width: 32,
      height: 32,
    };
    const result = computeMenuPlacement(offscreenAnchor, viewport, 0);

    expect(result.visible).toBe(false);
  });

  it('returns visible: false when tiny viewport cannot accommodate MENU_MIN_HEIGHT', () => {
    const tinyViewport: ViewportBounds = { innerWidth: 400, innerHeight: 150 };
    const anchor: AnchorRect = {
      left: 100,
      right: 132,
      top: 60,
      bottom: 90,
      width: 32,
      height: 30,
    };
    const result = computeMenuPlacement(anchor, tinyViewport, 40);

    expect(result.visible).toBe(false);
  });
});
