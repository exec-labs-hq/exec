import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import path from 'node:path';

import {
  MACOS_TARGETS,
  audioEngineBuildPlan,
  assertNativeRuntimeTarget,
  bundledAudioEnginePath,
  harnessRuntimePaths,
  parseTarget,
  repositoryRoot,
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
