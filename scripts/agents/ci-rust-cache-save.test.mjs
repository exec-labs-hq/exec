import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const workflows = Object.fromEntries(['desktop-rust', 'voice-audio'].map((name) => [name,
  parse(readFileSync(`${root}.github/workflows/${name}.yml`, 'utf8')),
]));

for (const name of ['desktop-rust', 'voice-audio']) {
  test(`${name} saves the Rust cache right after each compile step, never after tests`, () => {
    for (const [id, job] of Object.entries(workflows[name].jobs)) {
      const steps = job.steps;
      const setup = steps.find((step) => step.uses === './.github/actions/setup-rust');
      assert.equal(setup?.id, 'rust', `${id} must expose the cache key`);
      const save = steps.findIndex((step) => step.uses === './.github/actions/save-rust-cache');
      assert.ok(save > 0, `${id} must save the Rust cache`);
      assert.equal(steps[save].with.key, '${{ steps.rust.outputs.cache-key }}');
      assert.equal(steps[save].with.hit, '${{ steps.rust.outputs.cache-hit }}');
      const before = steps[save - 1].run ?? '';
      assert.match(before, /cargo (?:test .*--no-run|build|clippy)|prepare-execd-runtime/, `${id}: save must follow compilation`);
      for (const step of steps.slice(0, save)) {
        assert.doesNotMatch(step.run ?? '', /cargo test(?!.*--no-run)/, `${id}: tests must run after the save`);
      }
    }
  });
}
