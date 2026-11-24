import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import {
  BOT_COLOR_IDS,
  BOT_SHAPE_IDS,
  LEGACY_APPEARANCE_IDS,
  appearanceLook,
  composeAppearanceId,
  isPersonalAppearanceId,
  STANDARD_APPEARANCE_ID,
  appearanceOf,
  readPersonalAppearance,
  resolveAppearanceId,
} from '../personal-appearance.js';

test('keeps the eight single-word presets valid', () => {
  expect([...LEGACY_APPEARANCE_IDS]).toEqual(['teal', 'coral', 'violet', 'blue', 'amber', 'rose', 'slate', 'mint']);
  for (const id of LEGACY_APPEARANCE_IDS) expect(isPersonalAppearanceId(id)).toBe(true);
});

test('every shape and color pair is a valid preset that parses back to itself', () => {
  for (const shape of BOT_SHAPE_IDS) {
    for (const color of BOT_COLOR_IDS) {
      const id = composeAppearanceId(shape, color);
      expect(isPersonalAppearanceId(id)).toBe(true);
      expect(appearanceLook(id)).toEqual({ shape, color });
    }
  }
});

test('legacy presets resolve to a shape and a color of their own name', () => {
  for (const id of LEGACY_APPEARANCE_IDS) expect(appearanceLook(id).color).toBe(id);
  expect(new Set(LEGACY_APPEARANCE_IDS.map((id) => appearanceLook(id).shape)).size).toBe(8);
});

test('malformed composed presets are not valid', () => {
  for (const value of ['pill', 'pill-neon', 'neon-blue', 'pill-blue-blue', 'pill_blue', '-blue', 'Pill-blue', 'toString', '__proto__'])
    expect(isPersonalAppearanceId(value)).toBe(false);
});

test('unknown or malformed values degrade to the standard face', () => {
  for (const value of ['neon', '', null, undefined, 7, {}]) expect(resolveAppearanceId(value)).toBe(STANDARD_APPEARANCE_ID);
  expect(appearanceLook('pill-neon' as never)).toEqual(appearanceLook(STANDARD_APPEARANCE_ID));
  expect(appearanceLook('invalid' as never)).toEqual({ shape: 'flag', color: 'slate' });
  expect(appearanceOf({})).toBe(STANDARD_APPEARANCE_ID);
  expect(appearanceOf({ appearance: { preset: 'nope', isDefault: false } })).toBe(STANDARD_APPEARANCE_ID);
});

test('native appearance preset lists match the UI appearance model', () => {
  const rel = '../../../../../src-tauri/crates/exec-domain/src/store/tasks/appearance.rs';
  const path = import.meta.url.startsWith('file:')
    ? fileURLToPath(new URL(rel, import.meta.url))
    : resolve(process.cwd(), new URL(rel, import.meta.url).pathname.replace(/^\//, ''));
  const rust = readFileSync(path, 'utf8');
  const parseList = (name: string): string[] => {
    const match = rust.match(new RegExp(`const ${name}: &\\[&str\\] = &\\[([\\s\\S]*?)\\];`));
    expect(match?.[1], `missing ${name} in appearance.rs`).toBeDefined();
    return [...match![1]!.matchAll(/"([^"]+)"/g)].map(item => item[1]!);
  };
  expect(parseList('PRESETS')).toEqual([...LEGACY_APPEARANCE_IDS]);
  expect(parseList('SHAPES')).toEqual([...BOT_SHAPE_IDS]);
  expect(parseList('COLORS')).toEqual([...BOT_COLOR_IDS]);
});

test('reads the native appearance shape and whether it follows the default', () => {
  expect(readPersonalAppearance({ preset: 'mint', isDefault: true })).toEqual({ preset: 'mint', isDefault: true });
  expect(readPersonalAppearance({ preset: 'rose', isDefault: false })).toEqual({ preset: 'rose', isDefault: false });
  expect(readPersonalAppearance(undefined)).toEqual({ preset: STANDARD_APPEARANCE_ID, isDefault: true });
});
