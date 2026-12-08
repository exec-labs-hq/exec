import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import test from 'node:test';
import path from 'node:path';
import { buildHermeticOssEnvironment } from './safe-dotenv.mjs';

import {
  MACOS_TARGETS,
  REQUIRED_CORE_BUNDLED_ENTRYPOINTS,
  audioEngineBuildPlan,
  audioEngineEnvironment,
  assertNativeRuntimeTarget,
  bundledAudioEnginePath,
  copyRuntimeFiles,
  ensureHostBuildDependencies,
  harnessRuntimePaths,
  parseRuntimeCliArguments,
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

test('the generated runtime is confined to Tauri resources or an explicit isolated output directory', () => {
  const paths = harnessRuntimePaths('/workspace');
  assert.equal(paths.destination, '/workspace/apps/desktop/src-tauri/resources/exec-harness');
  assert.match(paths.temporary, /^\/workspace\/apps\/desktop\/src-tauri\/resources\/\.exec-harness-\d+\.staging$/);

  const isolated = harnessRuntimePaths('/workspace', '/isolated/resources');
  assert.equal(isolated.destination, '/isolated/resources/exec-harness');
  assert.equal(isolated.lock, '/isolated/resources/.exec-harness.lock');
  assert.throws(() => harnessRuntimePaths('/workspace', 'relative/resources'), /absolute/);

  assert.deepEqual(
    parseRuntimeCliArguments([
      '--host',
      '--output-dir', '/isolated/resources',
      '--core-dist-dir', '/isolated/core-dist',
      '--studio-dist-dir', '/isolated/studio-dist',
    ], 'arm64'),
    {
      target: armTarget,
      outputDirectory: '/isolated/resources',
      coreDistDirectory: '/isolated/core-dist',
      studioDistDirectory: '/isolated/studio-dist',
    },
  );
  assert.throws(() => parseRuntimeCliArguments(['--host', '--output-dir', 'rel']), /absolute/);
});

test('runtime staging rebuilds and embeds the target-matched audio engine', () => {
  const plan = audioEngineBuildPlan('/workspace', armTarget);
  assert.equal(plan.command, 'cargo');
  assert.deepEqual(plan.args, [
    'build', '--manifest-path', '/workspace/packages/engine/Cargo.toml',
    '--locked', '--release', '--target', armTarget, '--bin', 'exec-audiod',
  ]);
  assert.equal(plan.source, '/workspace/packages/engine/target/aarch64-apple-darwin/release/exec-audiod');
  assert.equal(
    bundledAudioEnginePath('/workspace/apps/desktop/src-tauri/resources/.exec-harness-123.staging'),
    '/workspace/apps/desktop/src-tauri/resources/.exec-harness-123.staging/engine/target/release/exec-audiod',
  );
});

test('audioEngineBuildPlan honors EXEC_ENGINE_CARGO_TARGET_DIR and ignores ambient CARGO_TARGET_DIR when unset', () => {
  const relocated = audioEngineBuildPlan('/workspace', armTarget, {
    EXEC_ENGINE_CARGO_TARGET_DIR: '.cache/engine-target',
  });
  assert.deepEqual(relocated.args, [
    'build', '--manifest-path', '/workspace/packages/engine/Cargo.toml',
    '--target-dir', '/workspace/.cache/engine-target', '--locked', '--release',
    '--target', armTarget, '--bin', 'exec-audiod',
  ]);
  assert.equal(relocated.source, '/workspace/.cache/engine-target/aarch64-apple-darwin/release/exec-audiod');

  const defaultWithAmbient = audioEngineBuildPlan('/workspace', armTarget, {
    CARGO_TARGET_DIR: '/cache/src-tauri-target',
  });
  assert.ok(!defaultWithAmbient.args.includes('--target-dir'));
  assert.equal(defaultWithAmbient.source, '/workspace/packages/engine/target/aarch64-apple-darwin/release/exec-audiod');

  const strippedEnv = audioEngineEnvironment({ PATH: '/usr/bin', CARGO_TARGET_DIR: '/cache/src-tauri-target' });
  assert.equal('CARGO_TARGET_DIR' in strippedEnv, false);
  assert.equal(strippedEnv.PATH, '/usr/bin');

  const explicitEnv = audioEngineEnvironment({
    PATH: '/usr/bin', CARGO_TARGET_DIR: '/cache/src-tauri-target', EXEC_ENGINE_CARGO_TARGET_DIR: '/cache/engine-target',
  });
  assert.equal(explicitEnv.EXEC_ENGINE_CARGO_TARGET_DIR, '/cache/engine-target');
});

test('only Intel audio Cargo receives the explicit static ONNX Runtime from the OSS build', () => {
  const environment = buildHermeticOssEnvironment({
    EXEC_INTEL_ORT_LIB_DIR: '/cache/intel-ort', ORT_LIB_PATH: '/unexpected/ort', ORT_PREFER_DYNAMIC_LINK: '1',
  });
  assert.equal(environment.ORT_LIB_PATH ?? environment.ORT_PREFER_DYNAMIC_LINK, undefined);
  assert.deepEqual(audioEngineEnvironment(environment, armTarget), environment);
  assert.equal(audioEngineEnvironment(environment, intelTarget).ORT_LIB_PATH, '/cache/intel-ort');
  assert.equal(audioEngineEnvironment(environment, intelTarget).ORT_PREFER_DYNAMIC_LINK, '0');
  assert.throws(() => audioEngineEnvironment({ EXEC_INTEL_ORT_LIB_DIR: 'relative' }, intelTarget), /absolute/);
});

test('Tauri maps the generated runtime, notification helper and media helper to stable bundle resource paths', async () => {
  const pathname = path.join(repositoryRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');
  const config = JSON.parse(await readFile(pathname, 'utf8'));
  assert.deepEqual(config.bundle.resources, {
    'resources/exec-harness': 'exec-harness',
    'resources/exec-notify.app': 'exec-notify.app',
    'resources/exec-media.app': 'exec-media.app',
    'resources/linux-runner': 'linux-runner',
  });
});

test('ensureHostBuildDependencies requires both tsc and esbuild in core and tsc in studio', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-host-deps-'));
  const ext = process.platform === 'win32' ? '.cmd' : '';
  try {
    const coreBinDir = path.join(root, 'packages', 'core', 'node_modules', '.bin');
    await mkdir(coreBinDir, { recursive: true });
    await writeFile(path.join(coreBinDir, `tsc${ext}`), '');
    await mkdir(path.join(root, 'packages', 'studio'), { recursive: true });

    const missingEsbuildCalls = [];
    await ensureHostBuildDependencies(root, async (cmd, args) => {
      missingEsbuildCalls.push([cmd, ...args]);
    });
    assert.deepEqual(missingEsbuildCalls, [
      ['npm', '--prefix', path.join(root, 'packages', 'core'), 'ci', '--include=dev'],
      ['npm', '--prefix', path.join(root, 'packages', 'studio'), 'ci', '--include=dev'],
    ]);

    await writeFile(path.join(coreBinDir, `esbuild${ext}`), '');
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

test('copyRuntimeFiles stages only package.json and bundled Core entrypoints with zero node_modules', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-copy-runtime-'));
  try {
    const paths = harnessRuntimePaths(root);
    await mkdir(paths.core, { recursive: true });
    await writeFile(path.join(paths.core, 'package.json'), '{"name":"exec-core","type":"module"}\n');
    await writeFile(path.join(paths.core, 'package-lock.json'), '{"lockfileVersion":3}\n');
    const dist = path.join(paths.core, 'dist');
    for (const rel of REQUIRED_CORE_BUNDLED_ENTRYPOINTS) {
      const target = path.join(dist, rel);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, 'export {};\n');
    }
    const fakeNode = path.join(root, 'node');
    const fakeEngine = path.join(root, 'exec-audiod');
    await writeFile(fakeNode, '#!/bin/sh\nexit 0\n');
    await writeFile(fakeEngine, '#!/bin/sh\nexit 0\n');
    await chmod(fakeNode, 0o555);
    await chmod(fakeEngine, 0o755);

    await copyRuntimeFiles(paths, fakeNode, fakeEngine, dist);
    assert.equal((await lstat(path.join(paths.temporary, 'node'))).mode & 0o777, 0o755);
    assert.equal((await lstat(fakeNode)).mode & 0o777, 0o555);
    const stagedCore = path.join(paths.temporary, 'core');
    assert.equal((await lstat(path.join(stagedCore, 'package.json'))).isFile(), true);
    await assert.rejects(lstat(path.join(stagedCore, 'node_modules')), { code: 'ENOENT' });
    await assert.rejects(lstat(path.join(stagedCore, 'package-lock.json')), { code: 'ENOENT' });
    for (const rel of REQUIRED_CORE_BUNDLED_ENTRYPOINTS) {
      assert.equal((await lstat(path.join(stagedCore, 'dist', rel))).isFile(), true);
    }

    await rm(path.join(dist, 'harness-host/packs/pi/mcp/extension.js'));
    await rm(paths.temporary, { recursive: true, force: true });
    await assert.rejects(copyRuntimeFiles(paths, fakeNode, fakeEngine, dist), /extension\.js/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('concurrent cold staging installs dependencies only inside the staging lock', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-stage-lock-'));
  const lock = path.join(root, 'apps', 'desktop', 'src-tauri', 'resources', '.exec-harness.lock');
  const ext = process.platform === 'win32' ? '.cmd' : '';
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
      await writeFile(path.join(bin, `tsc${ext}`), '');
      if (pkg === 'core') await writeFile(path.join(bin, `esbuild${ext}`), '');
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

test('stageHarnessRuntime strips ambient CARGO_TARGET_DIR from engine cargo build unless EXEC_ENGINE_CARGO_TARGET_DIR is set', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-engine-env-'));
  const ext = process.platform === 'win32' ? '.cmd' : '';
  try {
    for (const pkg of ['core', 'studio']) {
      const bin = path.join(root, 'packages', pkg, 'node_modules', '.bin');
      await mkdir(bin, { recursive: true });
      await writeFile(path.join(bin, `tsc${ext}`), '');
      if (pkg === 'core') await writeFile(path.join(bin, `esbuild${ext}`), '');
    }
    const target = targetForArchitecture();
    let capturedCargoEnv;
    await assert.rejects(
      stageHarnessRuntime(target, {
        root,
        environment: { PATH: '/usr/bin', CARGO_TARGET_DIR: '/cache/src-tauri-target' },
        runCommand: async (command, _args, _cwd, env) => {
          if (command === 'cargo') {
            capturedCargoEnv = env;
            throw new Error('stop at cargo');
          }
        },
      }),
      /stop at cargo/,
    );
    assert.equal('CARGO_TARGET_DIR' in capturedCargoEnv, false);
    assert.equal(capturedCargoEnv.PATH, '/usr/bin');

    let capturedCargoArgs;
    await assert.rejects(
      stageHarnessRuntime(target, {
        root,
        environment: {
          PATH: '/usr/bin',
          CARGO_TARGET_DIR: '/cache/src-tauri-target',
          EXEC_ENGINE_CARGO_TARGET_DIR: 'relocated-engine',
        },
        runCommand: async (command, args) => {
          if (command === 'cargo') {
            capturedCargoArgs = args;
            throw new Error('stop at relocated cargo');
          }
        },
      }),
      /stop at relocated cargo/,
    );
    assert.equal(
      capturedCargoArgs[capturedCargoArgs.indexOf('--target-dir') + 1],
      path.join(root, 'relocated-engine'),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
