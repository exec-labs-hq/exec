import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import path from 'node:path';

import {
  MACOS_TARGETS,
  SIDECAR_NAMES,
  parseStageArguments,
  repositoryRoot,
  stagePlan,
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
