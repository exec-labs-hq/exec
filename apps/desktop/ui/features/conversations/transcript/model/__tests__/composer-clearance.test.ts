import { expect, test } from 'vitest';

import {
  SURFACE_BREATHING_ROOM,
  SURFACE_MIN_BOTTOM_INSET,
  surfaceBottomInset,
} from '../composer-clearance.js';

test('a docked composer is cleared with breathing room above it', () => {
  expect(surfaceBottomInset(120)).toBe(120 + SURFACE_BREATHING_ROOM);
  expect(surfaceBottomInset(160.4)).toBe(160 + SURFACE_BREATHING_ROOM);
});

test('an unmeasured or absent composer still leaves a minimum inset', () => {
  // Zero would render the final line flush against the bottom of the window.
  for (const height of [0, -40, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(surfaceBottomInset(height)).toBe(SURFACE_MIN_BOTTOM_INSET);
  }
  expect(surfaceBottomInset(1)).toBeGreaterThanOrEqual(SURFACE_MIN_BOTTOM_INSET);
});

test('the inset grows with the composer so every surface tracks it as it expands', () => {
  expect(surfaceBottomInset(160)).toBeGreaterThan(surfaceBottomInset(96));
});
