import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const scriptPath = fileURLToPath(new URL('./prepare-rust-cache.sh', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;

function parseEnvFile(envPath) {
  const entries = readFileSync(envPath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const separator = line.indexOf('=');
      assert.ok(separator > 0, `expected KEY=VALUE line, got: ${line}`);
      return [line.slice(0, separator), line.slice(separator + 1)];
    });
  return Object.fromEntries(entries);
}

function runPrepare(root, cacheRoot, runnerName, extraEnv = {}) {
  const githubEnv = join(mkdtempSync(join(root, 'env-')), 'github-env');
  const env = {
    ...process.env,
    EXEC_CI_CACHE_ROOT: cacheRoot,
    GITHUB_ENV: githubEnv,
    ...extraEnv,
  };
  if (runnerName === undefined) {
    delete env.RUNNER_NAME;
  } else {
    env.RUNNER_NAME = runnerName;
  }
  const result = spawnSync('/bin/bash', [scriptPath], { encoding: 'utf8', env });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return parseEnvFile(githubEnv);
}

test('EXEC_CI_CARGO_TARGET=engine points CARGO_TARGET_DIR at engine-target under macOS /bin/bash', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'exec-rust-cache-engine-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cacheRoot = join(root, 'cache');

  const engineExported = runPrepare(root, cacheRoot, 'exec-macos-arm64-2', {
    EXEC_CI_CARGO_TARGET: 'engine',
  });
  assert.equal(engineExported.CARGO_TARGET_DIR, engineExported.EXEC_ENGINE_CARGO_TARGET_DIR);
  assert.notEqual(engineExported.CARGO_TARGET_DIR, engineExported.EXEC_SIDECAR_CARGO_TARGET_DIR);
});

test('separate RUNNER_NAME values produce disjoint target directories and disable incremental builds', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'exec-rust-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cacheRoot = join(root, 'cache');

  const runnerTwo = runPrepare(root, cacheRoot, 'exec-macos-arm64-2');
  const runnerThree = runPrepare(root, cacheRoot, 'exec-macos-arm64-3');

  assert.notEqual(runnerTwo.CARGO_TARGET_DIR, runnerThree.CARGO_TARGET_DIR);
  assert.notEqual(runnerTwo.EXEC_ENGINE_CARGO_TARGET_DIR, runnerThree.EXEC_ENGINE_CARGO_TARGET_DIR);
  assert.equal(runnerTwo.EXEC_SIDECAR_CARGO_TARGET_DIR, runnerTwo.CARGO_TARGET_DIR);
  assert.equal(runnerTwo.CARGO_INCREMENTAL, '0');
  assert.equal(runnerThree.CARGO_INCREMENTAL, '0');
  assert.ok(existsSync(runnerTwo.CARGO_TARGET_DIR));
  assert.ok(existsSync(runnerTwo.EXEC_ENGINE_CARGO_TARGET_DIR));
});

test('unsafe RUNNER_NAME values are sanitized into a single safe directory inside EXEC_CI_CACHE_ROOT', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'exec-rust-cache-sanitize-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cacheRoot = join(root, 'cache');

  for (const unsafeName of ['../weird runner/name', '..', '///', '']) {
    const exported = runPrepare(root, cacheRoot, unsafeName);
    const runnerDir = dirname(exported.CARGO_TARGET_DIR);
    assert.equal(dirname(runnerDir), resolve(cacheRoot, 'rust'));
    assert.match(basename(runnerDir), /^[A-Za-z0-9._-]+$/);
    assert.notEqual(basename(runnerDir), '.');
    assert.notEqual(basename(runnerDir), '..');
  }
});

test('daily GC preserves old .rlib/.dylib deps while pruning superseded hashed binaries and .dSYM bundles', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'exec-rust-cache-gc-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cacheRoot = join(root, 'cache');
  const runnerRoot = join(cacheRoot, 'rust', 'exec-macos-arm64-2');
  const debugDeps = join(runnerRoot, 'desktop-target', 'debug', 'deps');
  const releaseDeps = join(runnerRoot, 'desktop-target', 'aarch64-apple-darwin', 'release', 'deps');
  mkdirSync(debugDeps, { recursive: true });
  mkdirSync(releaseDeps, { recursive: true });

  const tenDaysAgo = new Date(Date.now() - 10 * DAY_MS);
  const oldRlib = join(debugDeps, 'libtokio-0123456789abcdef.rlib');
  const oldRmeta = join(debugDeps, 'libtokio-0123456789abcdef.rmeta');
  const oldProcMacro = join(debugDeps, 'libserde_derive-0123456789abcdef.dylib');
  writeFileSync(oldRlib, 'rlib');
  writeFileSync(oldRmeta, 'rmeta');
  writeFileSync(oldProcMacro, 'dylib');
  chmodSync(oldProcMacro, 0o755);
  for (const file of [oldRlib, oldRmeta, oldProcMacro]) {
    utimesSync(file, tenDaysAgo, tenDaysAgo);
  }

  // Create 3 hashed `integration-*` binaries with keep=2 so the oldest hash (+ .d + .dSYM) is pruned.
  const hashes = ['1111111111111111', '2222222222222222', '3333333333333333'];
  hashes.forEach((hash, idx) => {
    const bin = join(releaseDeps, `integration-${hash}`);
    const depInfo = `${bin}.d`;
    const dsymFile = join(`${bin}.dSYM`, 'Contents', 'Resources', 'DWARF', `integration-${hash}`);
    mkdirSync(dirname(dsymFile), { recursive: true });
    writeFileSync(bin, 'bin');
    chmodSync(bin, 0o755);
    writeFileSync(depInfo, 'dep');
    writeFileSync(dsymFile, 'dwarf');
    const mtime = new Date(Date.now() - (5 - idx) * DAY_MS);
    utimesSync(bin, mtime, mtime);
  });

  // Also plant an orphan .dSYM whose binary is already gone.
  const orphanDsym = join(releaseDeps, 'execd-aaaaaaaaaaaaaaaa.dSYM');
  mkdirSync(orphanDsym, { recursive: true });

  runPrepare(root, cacheRoot, 'exec-macos-arm64-2', { EXEC_CI_KEEP_BINS_PER_PREFIX: '2' });

  assert.equal(existsSync(oldRlib), true, 'unchanged >7d .rlib must not be deleted');
  assert.equal(existsSync(oldRmeta), true, 'unchanged >7d .rmeta must not be deleted');
  assert.equal(existsSync(oldProcMacro), true, 'executable proc-macro .dylib must not be deleted');

  assert.equal(existsSync(join(releaseDeps, `integration-${hashes[0]}`)), false);
  assert.equal(existsSync(join(releaseDeps, `integration-${hashes[0]}.d`)), false);
  assert.equal(existsSync(join(releaseDeps, `integration-${hashes[0]}.dSYM`)), false);
  assert.equal(existsSync(join(releaseDeps, `integration-${hashes[1]}`)), true);
  assert.equal(existsSync(join(releaseDeps, `integration-${hashes[2]}`)), true);
  assert.equal(existsSync(join(releaseDeps, `integration-${hashes[2]}.dSYM`)), true);
  assert.equal(existsSync(orphanDsym), false, 'orphan .dSYM must be swept');

  // Same UTC day: GC must skip re-scanning until tomorrow.
  const extraOldBin = join(releaseDeps, 'integration-0000000000000000');
  writeFileSync(extraOldBin, 'bin');
  chmodSync(extraOldBin, 0o755);
  utimesSync(extraOldBin, tenDaysAgo, tenDaysAgo);
  runPrepare(root, cacheRoot, 'exec-macos-arm64-2', { EXEC_CI_KEEP_BINS_PER_PREFIX: '2' });
  assert.equal(existsSync(extraOldBin), true, 'GC must run at most once per UTC day');
});

test('exceeding EXEC_CI_MAX_RUST_CACHE_KB wipes and recreates target directories', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'exec-rust-cache-cap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cacheRoot = join(root, 'cache');
  const runnerRoot = join(cacheRoot, 'rust', 'exec-macos-arm64-2');
  const bloatedFile = join(runnerRoot, 'desktop-target', 'build', 'bloated.bin');
  mkdirSync(dirname(bloatedFile), { recursive: true });
  writeFileSync(bloatedFile, Buffer.alloc(64 * 1024, 1));

  const exported = runPrepare(root, cacheRoot, 'exec-macos-arm64-2', {
    EXEC_CI_MAX_RUST_CACHE_KB: '16',
  });

  assert.equal(existsSync(bloatedFile), false, 'cache exceeding size cap must be wiped');
  assert.equal(existsSync(exported.CARGO_TARGET_DIR), true);
  assert.equal(existsSync(exported.EXEC_ENGINE_CARGO_TARGET_DIR), true);
});
