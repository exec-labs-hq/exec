import { expect, test } from 'vitest';
import {
  PERSONAL_APPEARANCE_IDS,
  STANDARD_APPEARANCE_ID,
  appearanceOf,
  readPersonalAppearance,
  resolveAppearanceId,
} from '../personal-appearance.js';

test('offers the eight curated presets', () => {
  expect([...PERSONAL_APPEARANCE_IDS]).toEqual(['teal', 'coral', 'violet', 'blue', 'amber', 'rose', 'slate', 'mint']);
});

test('unknown or malformed values degrade to the standard face', () => {
  for (const value of ['neon', '', null, undefined, 7, {}]) expect(resolveAppearanceId(value)).toBe(STANDARD_APPEARANCE_ID);
  expect(appearanceOf({})).toBe(STANDARD_APPEARANCE_ID);
  expect(appearanceOf({ appearance: { preset: 'nope', isDefault: false } })).toBe(STANDARD_APPEARANCE_ID);
});

test('reads the native appearance shape and whether it follows the default', () => {
  expect(readPersonalAppearance({ preset: 'mint', isDefault: true })).toEqual({ preset: 'mint', isDefault: true });
  expect(readPersonalAppearance({ preset: 'rose', isDefault: false })).toEqual({ preset: 'rose', isDefault: false });
  expect(readPersonalAppearance(undefined)).toEqual({ preset: STANDARD_APPEARANCE_ID, isDefault: true });
});
