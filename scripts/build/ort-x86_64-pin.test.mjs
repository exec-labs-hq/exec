import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildHermeticOssEnvironment } from './safe-dotenv.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('ort-x86_64-pin.json stays aligned with packages/engine/execd/Cargo.toml', async () => {
  const pin = JSON.parse(await readFile(path.join(repoRoot, 'scripts/build/ort-x86_64-pin.json'), 'utf8'));
  const cargoToml = await readFile(path.join(repoRoot, 'packages/engine/execd/Cargo.toml'), 'utf8');
  const tauriConf = JSON.parse(await readFile(path.join(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'));

  assert.match(pin.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pin.gitTag, `v${pin.version}`);
  assert.equal(pin.deploymentTarget, tauriConf.bundle.macOS.minimumSystemVersion);
  assert.equal(pin.repoUrl, 'https://github.com/microsoft/onnxruntime.git');
  assert.match(pin.cacheVersion, /^v\d+$/);

  const match = cargoToml.match(/^\s*ort\s*=\s*\{\s*version\s*=\s*"=([^"]+)"/m);
  assert.ok(match, 'Expected exact pinned ort version in packages/engine/execd/Cargo.toml');
  assert.equal(
    pin.ortCrateVersion,
    match[1],
    'ort-x86_64-pin.json ortCrateVersion must match packages/engine/execd/Cargo.toml so cached libonnxruntime.a stays ABI-compatible',
  );
});

test('buildHermeticOssEnvironment preserves ORT_LIB_PATH for x86_64 engine builds', () => {
  const clean = buildHermeticOssEnvironment({
    PATH: '/usr/bin',
    ORT_LIB_PATH: '/tmp/ort-x86_64',
    UNSAFE_SECRET: 'should-be-dropped',
  });
  assert.equal(clean.ORT_LIB_PATH, '/tmp/ort-x86_64');
  assert.equal(clean.UNSAFE_SECRET, undefined);
  assert.equal(clean.EXEC_OSS_HERMETIC, '1');
});

test('Rust CI cache keys include runner.arch and prepare-rust-cache prunes x86_64-apple-darwin', async () => {
  const setupRust = await readFile(path.join(repoRoot, '.github/actions/setup-rust/action.yml'), 'utf8');
  assert.match(setupRust, /key:\s*rust-\$\{\{\s*runner\.os\s*\}\}-\$\{\{\s*runner\.arch\s*\}\}-/);
  assert.match(setupRust, /restore-keys:\s*\|\s*\n\s*rust-\$\{\{\s*runner\.os\s*\}\}-\$\{\{\s*runner\.arch\s*\}\}-/);

  const prepareCache = await readFile(path.join(repoRoot, 'scripts/ci/prepare-rust-cache.sh'), 'utf8');
  assert.match(prepareCache, /\$desktop_target\/x86_64-apple-darwin\/release\/deps/);
  assert.match(prepareCache, /\$engine_target\/x86_64-apple-darwin\/release\/deps/);
});

test('desktop-release.yml enables Intel x86_64 by default with cached ORT_LIB_PATH', async () => {
  const workflow = await readFile(path.join(repoRoot, '.github/workflows/desktop-release.yml'), 'utf8');
  assert.match(workflow, /intel:\s*\n\s*description:[^\n]*\n\s*required:\s*false\s*\n\s*default:\s*true/);
  assert.match(workflow, /build-ort-macos-x86_64\.sh/);
  assert.match(workflow, /ORT_LIB_PATH=/);
});
