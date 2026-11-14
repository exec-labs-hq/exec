import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import test from 'node:test';
import path from 'node:path';

import {
  MACOS_TARGETS,
  audioEngineBuildPlan,
  assertNativeRuntimeTarget,
  bundledAudioEnginePath,
  ensureHostBuildDependencies,
  harnessRuntimePaths,
  parseTarget,
  repositoryRoot,
  stageHarnessRuntime,
  targetForArchitecture,
} from './stage-execd-harness-runtime.mjs';

const armTarget = 'aarch64-apple-darwin';
const intelTarget = 'x86_64-apple-darwin';

test('the runtime staging CLI accepts one explicit macOS target or the host', () => {
  assert.equal(parseTarget(['--target', armTarget]), armTarget);
  assert.equal(parseTarget(['--host'], 'arm64'), armTarget);
  assert.equal(targetForArchitecture('x64'), intelTarget);
  assert.throws(() => parseTarget([]), /Specify --host/);
  assert.throws(() => parseTarget(['--target', 'linux']), /Unsupported macOS target/);
  assert.throws(() => parseTarget(['--target', armTarget, '--extra']), /Specify --host/);
});

test('the embedded Node runtime always matches the packaged architecture', () => {
  assert.equal(MACOS_TARGETS[armTarget], 'arm64');
  assert.equal(MACOS_TARGETS[intelTarget], 'x64');
  assert.doesNotThrow(() => assertNativeRuntimeTarget(armTarget, 'arm64'));
  assert.doesNotThrow(() => assertNativeRuntimeTarget(intelTarget, 'x64'));
  assert.throws(() => assertNativeRuntimeTarget(armTarget, 'x64'), /requires a native arm64/);
});

test('the generated runtime is confined to Tauri resources', () => {
  const paths = harnessRuntimePaths('/workspace');
  assert.equal(paths.destination, '/workspace/apps/desktop/src-tauri/resources/exec-harness');
  assert.match(paths.temporary, /^\/workspace\/apps\/desktop\/src-tauri\/resources\/\.exec-harness-\d+\.staging$/);
});

test('runtime staging rebuilds and embeds the target-matched audio engine', () => {
  const plan = audioEngineBuildPlan('/workspace', armTarget);
  assert.equal(plan.command, 'cargo');
  assert.deepEqual(plan.args, [
    'build',
    '--manifest-path', '/workspace/packages/engine/Cargo.toml',
    '--locked',
    '--release',
    '--target', armTarget,
    '--bin', 'exec-audiod',
  ]);
  assert.equal(
    plan.source,
    '/workspace/packages/engine/target/aarch64-apple-darwin/release/exec-audiod',
  );
  assert.equal(
    bundledAudioEnginePath('/workspace/apps/desktop/src-tauri/resources/.exec-harness-123.staging'),
    '/workspace/apps/desktop/src-tauri/resources/.exec-harness-123.staging/engine/target/release/exec-audiod',
  );
});

test('Tauri maps the generated runtime and notification helper to stable bundle resource paths', async () => {
  const pathname = path.join(repositoryRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');
  const config = JSON.parse(await readFile(pathname, 'utf8'));
  assert.deepEqual(config.bundle.resources, {
    'resources/exec-harness': 'exec-harness',
    'resources/exec-notify.app': 'exec-notify.app',
  });
});

test('ensureHostBuildDependencies installs devDependencies only for packages missing tsc', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-host-deps-'));
  const binName = process.platform === 'win32' ? 'tsc.cmd' : 'tsc';
  try {
    const coreBinDir = path.join(root, 'packages', 'core', 'node_modules', '.bin');
    await mkdir(coreBinDir, { recursive: true });
    await writeFile(path.join(coreBinDir, binName), '');
    await mkdir(path.join(root, 'packages', 'studio'), { recursive: true });

    const calls = [];
    await ensureHostBuildDependencies(root, async (cmd, args) => {
      calls.push([cmd, ...args]);
    });

    assert.deepEqual(calls, [
      ['npm', '--prefix', path.join(root, 'packages', 'studio'), 'ci', '--include=dev'],
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('concurrent cold staging installs dependencies only inside the staging lock', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-stage-lock-'));
  const lock = path.join(root, 'apps', 'desktop', 'src-tauri', 'resources', '.exec-harness.lock');
  const binName = process.platform === 'win32' ? 'tsc.cmd' : 'tsc';
  const events = [];
  let installing = 0;
  const runCommand = async (command, args) => {
    if (command === 'npm' && args.includes('ci')) {
      const pkg = path.basename(args[args.indexOf('--prefix') + 1]);
      const locked = await readFile(path.join(lock, 'pid'), 'utf8').then(() => true, () => false);
      events.push(`ci:${pkg}:${locked ? 'locked' : 'unlocked'}`);
      installing += 1;
      assert.equal(installing, 1, 'npm ci invocations must never overlap');
      await new Promise((resolve) => setTimeout(resolve, 50));
      const bin = path.join(root, 'packages', pkg, 'node_modules', '.bin');
      await mkdir(bin, { recursive: true });
      await writeFile(path.join(bin, binName), '');
      installing -= 1;
      return;
    }
    throw new Error('stop after dependencies');
  };
  try {
    await mkdir(path.join(root, 'packages', 'core'), { recursive: true });
    await mkdir(path.join(root, 'packages', 'studio'), { recursive: true });
    const target = targetForArchitecture();
    const results = await Promise.allSettled([
      stageHarnessRuntime(target, { root, runCommand }),
      stageHarnessRuntime(target, { root, runCommand }),
    ]);
    for (const result of results) {
      assert.equal(result.status, 'rejected');
      assert.match(result.reason.message, /stop after dependencies/);
    }
    assert.deepEqual(events, ['ci:core:locked', 'ci:studio:locked']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
