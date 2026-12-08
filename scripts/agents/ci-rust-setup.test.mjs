import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const actionURL = new URL('../../.github/actions/setup-rust/action.yml', import.meta.url);

function setup() {
  assert.ok(existsSync(actionURL), 'Rust jobs need a shared setup action');
  return parse(readFileSync(actionURL, 'utf8')).runs.steps;
}

for (const name of ['desktop-rust', 'voice-audio']) {
  test(`${name} sets up Rust, prepares the build cache, and bounds parallel build resources in every job`, () => {
    const workflow = parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));
    // The Linux `changes` and `gate` jobs build nothing.
    const jobs = Object.entries(workflow.jobs).filter(([, job]) => job['runs-on'] === 'macos-15');
    assert.ok(jobs.length > 0, `${name} must define at least one job`);
    for (const [jobId, job] of jobs) {
      const jobSteps = job.steps ?? [];
      assert.ok(jobSteps.some((step) => step.uses === './.github/actions/setup-rust'),
        `${jobId} must use ./.github/actions/setup-rust`);
      assert.ok(jobSteps.some((step) => /\bprepare-rust-cache\.sh\b/.test(String(step.run ?? ''))),
        `${jobId} must invoke prepare-rust-cache.sh`);
      assert.ok(!jobSteps.some((step) => step.uses?.startsWith('dtolnay/rust-toolchain@')),
        `${jobId}: use the shared action so the toolchain stays pinned in one place`);
    }
    assert.equal(Number(workflow.env.CARGO_BUILD_JOBS), 4);
    assert.equal(Number(workflow.env.RUST_TEST_THREADS), 4);
  });
}

test('Rust setup pins the toolchain and restores the cache before the build cache is prepared', () => {
  const steps = setup();
  const toolchain = steps.find((step) => step.uses?.startsWith('dtolnay/rust-toolchain@'));
  assert.ok(toolchain, 'the action must install the pinned toolchain');
  assert.equal(toolchain.with.components, 'rustfmt, clippy');
  assert.match(toolchain.with.toolchain, /^\d+\.\d+\.\d+$/u, 'pin an exact toolchain version');
  const restore = steps.find((step) => step.uses?.startsWith('actions/cache/restore@'));
  assert.ok(restore, 'the action must restore the Cargo build cache');
  assert.match(String(restore.with.key), /hashFiles\('\*\*\/Cargo\.lock'\)/u);
});
