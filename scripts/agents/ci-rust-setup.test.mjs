import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const actionURL = new URL('../../.github/actions/setup-rust/action.yml', import.meta.url);

function setup() {
  assert.ok(existsSync(actionURL), 'Rust jobs need a shared setup that exposes the provisioned rustup');
  return parse(readFileSync(actionURL, 'utf8')).runs.steps;
}

for (const name of ['desktop-rust', 'engine', 'runtime-diagnostics']) {
  test(`${name} exposes rustup before setup and bounds parallel build resources`, () => {
    const workflow = parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));
    const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);
    assert.ok(steps.some((step) => step.uses === './.github/actions/setup-rust'));
    assert.ok(!steps.some((step) => step.uses?.startsWith('dtolnay/rust-toolchain@')),
      'direct setup can reinstall rustup before its bin directory is on PATH');
    assert.equal(Number(workflow.env.CARGO_BUILD_JOBS), 2);
    assert.equal(Number(workflow.env.RUST_TEST_THREADS), 2);
  });
}

test('Rust bootstrap exposes an installed rustup from outside the inherited PATH', (t) => {
  const steps = setup();
  const toolchainIndex = steps.findIndex((step) => step.uses?.startsWith('dtolnay/rust-toolchain@'));
  const bootstrap = steps.findIndex((step) => step.run?.includes('GITHUB_PATH'));
  assert.ok(bootstrap >= 0 && bootstrap < toolchainIndex, 'publish the tool path before the action probes rustup');
  assert.equal(steps[toolchainIndex].with.components, 'rustfmt, clippy');
  const root = mkdtempSync(join(tmpdir(), 'exec-ci-rust-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cargoRoot = join(root, 'cargo');
  const bin = join(cargoRoot, 'bin');
  const githubPath = join(root, 'github-path');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rustup'), '#!/bin/bash\nprintf "fixture rustup\\n"\n', { mode: 0o755 });
  const env = { ...process.env, CARGO_HOME: cargoRoot, PATH: '/usr/bin:/bin', GITHUB_PATH: githubPath };
  const before = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', 'command -v rustup'], { env });
  assert.notEqual(before.status, 0, 'fixture must reproduce the missing runner PATH entry');
  const result = spawnSync('/bin/bash', ['-euo', 'pipefail', '-c', steps[bootstrap].run], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const paths = readFileSync(githubPath, 'utf8').trim().split('\n');
  assert.ok(paths.includes(bin));
  const after = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', 'command -v rustup'], {
    env: { ...env, PATH: `${paths.join(':')}:${env.PATH}` }, encoding: 'utf8',
  });
  assert.equal(after.status, 0, after.stderr);
  assert.equal(after.stdout.trim(), join(bin, 'rustup'));
});

test('Rust bootstrap fails before installation when rustup was not provisioned', (t) => {
  const bootstrap = setup().find((step) => step.run?.includes('GITHUB_PATH'));
  const root = mkdtempSync(join(tmpdir(), 'exec-ci-rust-missing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const githubPath = join(root, 'github-path');
  const result = spawnSync('/bin/bash', ['-euo', 'pipefail', '-c', bootstrap.run], {
    env: { ...process.env, CARGO_HOME: join(root, 'missing'), GITHUB_PATH: githubPath }, encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /rustup/);
  assert.equal(existsSync(githubPath), false, 'do not continue into the auto-installer');
});
