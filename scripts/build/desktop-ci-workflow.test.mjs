import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const workflow = parse(await readFile(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8'));
const job = workflow.jobs['desktop-rust'];
const commands = job.steps.filter((step) => step.run).map((step) => step.run);

for (const script of ['stage-exec-notify.test.mjs', 'verify-exec-notify-package.test.mjs',
  'desktop-ci-workflow.test.mjs']) {
  test(`macOS CI runs ${script}`, () => {
    assert.match(String(job['runs-on']), /macos/);
    assert.ok(commands.some((command) => command.includes('node --test')
      && command.includes(`scripts/build/${script}`)), `Missing CI test: ${script}`);
  });
}

for (const script of ['verify-exec-notify-swift.mjs', 'verify-exec-notify-rust.mjs']) {
  test(`macOS CI executes ${script} as a mandatory gate`, () => {
    const step = job.steps.find((entry) => entry.run?.includes(`scripts/build/${script}`));
    assert.ok(step, `Missing native CI gate: ${script}`);
    assert.ok(!step['continue-on-error']);
    assert.ok(!step.if, 'Native helper checks must run on every CI invocation.');
  });
}

test('macOS workflow installs locked desktop dependencies before its package tests', () => {
  const install = job.steps.findIndex((step) => step.run?.includes('npm --prefix ../ ci'));
  const tests = job.steps.findIndex((step) => step.run?.includes('stage-exec-notify.test.mjs'));
  assert.ok(install >= 0 && tests > install);
});
