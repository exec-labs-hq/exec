import assert from 'node:assert/strict';
import test from 'node:test';

import { findTauriSkew, npmNameForCrate } from './check-tauri-alignment.mjs';

const cargo = (pairs) => pairs.map(([name, version]) => `[[package]]\nname = "${name}"\nversion = "${version}"\n`).join('\n');
const lock = (entries) => ({ packages: Object.fromEntries(Object.entries(entries).map(([name, version]) => [`node_modules/${name}`, { version }])) });

test('maps crates to their npm packages and ignores unrelated crates', () => {
  assert.equal(npmNameForCrate('tauri'), '@tauri-apps/api');
  assert.equal(npmNameForCrate('tauri-plugin-opener'), '@tauri-apps/plugin-opener');
  assert.equal(npmNameForCrate('serde'), null);
});

test('reports the exact skew that broke the release build (tauri 2.13 crate, @tauri-apps/api 2.11 npm)', () => {
  const skews = findTauriSkew(
    cargo([['tauri', '2.13.0'], ['tauri-plugin-opener', '2.7.3'], ['serde', '1.0.0']]),
    lock({ '@tauri-apps/api': '2.11.1', '@tauri-apps/plugin-opener': '2.5.4' }),
  );
  assert.equal(skews.length, 2);
  assert.match(skews[0], /tauri 2\.13\.0 .* @tauri-apps\/api 2\.11\.1/);
});

test('patch differences are fine, and a crate without an npm counterpart is skipped', () => {
  assert.deepEqual(findTauriSkew(
    cargo([['tauri', '2.13.4'], ['tauri-plugin-autostart', '2.7.0']]),
    lock({ '@tauri-apps/api': '2.13.0' }),
  ), []);
});
