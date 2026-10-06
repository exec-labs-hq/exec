import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import test from 'node:test';
import path from 'node:path';

import {
  MACOS_TARGETS,
  SIDECAR_NAMES,
  parseStageArguments,
  repositoryRoot,
  stagePlan,
  buildAndStage,
  releaseSigning,
} from './build-execd-sidecars.mjs';

test('the sidecar staging CLI accepts only explicit macOS build selections', () => {
  assert.deepEqual(parseStageArguments(['--host']), { targets: [], useHost: true });
  assert.deepEqual(parseStageArguments(['--target', MACOS_TARGETS[0]]), {
    targets: [MACOS_TARGETS[0]],
    useHost: false,
  });
  assert.deepEqual(parseStageArguments(['--all-macos']), {
    targets: [...MACOS_TARGETS],
    useHost: false,
  });
  assert.throws(() => parseStageArguments([]), /Specify --host/);
  assert.throws(() => parseStageArguments(['--target', 'linux']), /Unsupported macOS target/);
  assert.throws(() => parseStageArguments(['--host', '--target', MACOS_TARGETS[0]]), /not both/);
});

test('every staged input has Tauri target-suffixed external-binary name', () => {
  const plan = stagePlan(MACOS_TARGETS, '/workspace');
  assert.equal(plan.length, MACOS_TARGETS.length * SIDECAR_NAMES.length);
  for (const entry of plan) {
    assert.equal(path.basename(entry.destination), `${entry.name}-${entry.target}`);
    assert.match(entry.source, new RegExp(`/target/${entry.target}/release/${entry.name}$`));
  }
});

test('Tauri declares every staged executable input', async () => {
  const pathname = path.join(repositoryRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');
  const config = JSON.parse(await readFile(pathname, 'utf8'));
  assert.deepEqual(config.bundle.externalBin, [
    'binaries/execd',
    'binaries/execctl',
    'binaries/exec-mcp',
    'binaries/exec-memoryd',
    'binaries/exec-memory-ingest',
  ]);
});

test('each Tauri native rebuild prepares the executables launched beside the app', async () => {
  const pathname = path.join(repositoryRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');
  const config = JSON.parse(await readFile(pathname, 'utf8'));
  assert.equal(config.build.runner, '../../../scripts/build/desktop-cargo-runner.sh');
});

test('unchanged executables are not restaged and cannot trigger repeated native reloads', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-staging-'));
  try {
    const plan = stagePlan([MACOS_TARGETS[0]], root);
    for (const entry of plan) {
      await mkdir(path.dirname(entry.source), { recursive: true });
      await writeFile(entry.source, `fresh ${entry.name}`);
      await chmod(entry.source, 0o755);
    }
    const options = { root, run: async (command, args) => {
      assert.equal(command, 'cargo');
      assert.equal(args[args.indexOf('--target-dir') + 1], path.join(root, 'apps/desktop/src-tauri/target'));
      return { stdout: '' };
    } };
    await buildAndStage([MACOS_TARGETS[0]], options);
    for (const entry of plan) await utimes(entry.destination, 1, 1);
    await buildAndStage([MACOS_TARGETS[0]], options);
    for (const entry of plan) assert.equal((await stat(entry.destination)).mtimeMs, 1000);
    await writeFile(plan[0].source, 'updated daemon');
    await buildAndStage([MACOS_TARGETS[0]], options);
    assert.equal(await readFile(plan[0].destination, 'utf8'), 'updated daemon');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('release sidecars require real signing and development is explicit', () => {
  assert.equal(releaseSigning({}), null);
  assert.throws(() => releaseSigning({EXEC_REQUIRE_SIGNING: '1'}), /signing identity/);
  assert.throws(() => releaseSigning({EXEC_REQUIRE_SIGNING: '1', APPLE_SIGNING_IDENTITY: '-'}), /signing identity/);
  assert.equal(releaseSigning({EXEC_REQUIRE_SIGNING: '1', APPLE_SIGNING_IDENTITY: 'Developer ID Application: Example'}), 'Developer ID Application: Example');
});
