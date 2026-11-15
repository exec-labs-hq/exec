import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import test from 'node:test';
import path from 'node:path';

import {
  MACOS_TARGETS,
  buildAndStage,
  resolveTargetDir,
  stagePlan,
} from './build-execd-sidecars.mjs';

test('resolveTargetDir honors CARGO_TARGET_DIR and EXEC_SIDECAR_CARGO_TARGET_DIR unless isolated QA is active', () => {
  assert.equal(
    resolveTargetDir('/workspace', false, {}),
    '/workspace/apps/desktop/src-tauri/target',
  );
  assert.equal(
    resolveTargetDir('/workspace', false, { CARGO_TARGET_DIR: '/cache/cargo-target' }),
    '/cache/cargo-target',
  );
  assert.equal(
    resolveTargetDir('/workspace', false, { CARGO_TARGET_DIR: '.cache/sidecars' }),
    '/workspace/.cache/sidecars',
  );
  assert.equal(
    resolveTargetDir('/workspace', false, {
      CARGO_TARGET_DIR: '/cache/default',
      EXEC_SIDECAR_CARGO_TARGET_DIR: '/cache/sidecar-override',
    }),
    '/cache/sidecar-override',
  );
  assert.equal(
    resolveTargetDir('/workspace', true, {
      CARGO_TARGET_DIR: '/cache/default',
      EXEC_SIDECAR_CARGO_TARGET_DIR: '/cache/sidecar-override',
    }),
    '/workspace/apps/desktop/src-tauri/target/qa',
  );
});

test('relocated cargo target directories move both --target-dir and staged sources while isolated QA stays in target/qa', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-relocated-sidecars-'));
  try {
    for (const [envKey, relativeDir] of [
      ['CARGO_TARGET_DIR', 'relocated-cargo-target'],
      ['EXEC_SIDECAR_CARGO_TARGET_DIR', 'relocated-sidecar-target'],
    ]) {
      const environment = {
        ...(envKey === 'EXEC_SIDECAR_CARGO_TARGET_DIR' ? { CARGO_TARGET_DIR: 'ignored-target' } : {}),
        [envKey]: relativeDir,
      };
      const expectedTargetDir = path.join(root, relativeDir);
      const plan = stagePlan([MACOS_TARGETS[0]], root, false, environment);
      for (const entry of plan) {
        assert.ok(entry.source.startsWith(`${expectedTargetDir}/`));
        await mkdir(path.dirname(entry.source), { recursive: true });
        await writeFile(entry.source, `${envKey}:${entry.name}`);
        await chmod(entry.source, 0o755);
      }
      const builds = [];
      const staged = await buildAndStage([MACOS_TARGETS[0]], {
        root,
        environment,
        run: async (command, args) => {
          if (command === 'cargo') builds.push(args);
          return { stdout: '', stderr: '' };
        },
      });
      assert.equal(builds[0][builds[0].indexOf('--target-dir') + 1], expectedTargetDir);
      assert.equal(await readFile(staged[0].destination, 'utf8'), `${envKey}:${staged[0].name}`);
    }

    const qaPlan = stagePlan([MACOS_TARGETS[0]], root, true, { CARGO_TARGET_DIR: 'relocated-cargo-target' });
    for (const entry of qaPlan) {
      await mkdir(path.dirname(entry.source), { recursive: true });
      await writeFile(entry.source, `qa:${entry.name}`);
      await chmod(entry.source, 0o755);
    }
    const qaBuilds = [];
    await buildAndStage([MACOS_TARGETS[0]], {
      root,
      environment: { EXEC_ISOLATED_QA: '1', CARGO_TARGET_DIR: 'relocated-cargo-target' },
      run: async (command, args) => {
        if (command === 'cargo') qaBuilds.push(args);
        return { stdout: '', stderr: '' };
      },
    });
    assert.equal(
      qaBuilds[0][qaBuilds[0].indexOf('--target-dir') + 1],
      path.join(root, 'apps/desktop/src-tauri/target/qa'),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
