import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const read = (file) => readFileSync(`${root}${file}`, 'utf8');
const paths = JSON.parse(read('scripts/ci/ci-paths.json'));
const ruleset = JSON.parse(read('.github/rulesets/protected-branches.json'));
const required = ruleset.rules.find((rule) => rule.type === 'required_status_checks')
  .parameters.required_status_checks.map((check) => check.context);

// workflow -> the suite (scripts/ci/ci-paths.json) that gates its macOS jobs, and its required gate job.
const gated = {
  'desktop-rust': { suite: 'desktop-rust', gate: 'Desktop Host & Daemons gate' },
  'voice-audio': { suite: 'voice-audio', gate: null },
  studio: { suite: 'studio', gate: 'Studio gate' },
  'desktop-ui': { suite: 'editor', gate: 'Editor gate' },
};
const workflow = (name) => parse(read(`.github/workflows/${name}.yml`));
const RUN_ONLY_IF_AFFECTED = "${{ needs.changes.outputs.run == 'true' }}";

for (const [name, { suite, gate }] of Object.entries(gated)) {
  const isStructuralGated = (id, job) => {
    if (id === 'changes' || (gate && id === 'gate')) return false;
    if (job['runs-on'] === 'macos-15') return true;
    return !(job.if === undefined && required.includes(job.name));
  };
  const gatedEntries = (jobs) => Object.entries(jobs).filter(([id, job]) => isStructuralGated(id, job));

  test(`${name}: every gated job waits for the Linux change check and is skipped when unaffected`, () => {
    const { jobs } = workflow(name);
    const changes = jobs.changes;
    assert.equal(changes['runs-on'], 'ubuntu-24.04');
    const checkout = changes.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    assert.equal(checkout.with['fetch-depth'], 2, 'the diff needs the merge commit and its base');
    assert.equal(checkout.with['persist-credentials'], false);
    const decide = changes.steps.find((step) => step.uses === './.github/actions/changed-suites');
    assert.equal(decide.with.suite, suite);
    assert.ok(paths.suites[suite], `${suite} must exist in scripts/ci/ci-paths.json`);
    assert.ok(existsSync(`${root}${paths.suites[suite].workflow}`));
    const scopedJobs = gatedEntries(jobs);
    assert.ok(scopedJobs.length > 0);
    for (const [id, job] of scopedJobs) {
      const deps = Array.isArray(job.needs) ? job.needs : [job.needs];
      assert.ok(deps.includes('changes'), `${name}.${id} must depend on changes`);
      assert.equal(job.if, RUN_ONLY_IF_AFFECTED, `${name}.${id}`);
    }
  });

  test(`${name}: the suite's own workflow is never ignored`, () => {
    assert.equal(paths.suites[suite].workflow, `.github/workflows/${name}.yml`);
  });

  if (gate) {
    test(`${name}: the required gate runs always, on Linux, and waits for every gated job`, () => {
      const { jobs } = workflow(name);
      assert.equal(jobs.gate.name, gate);
      assert.equal(jobs.gate['runs-on'], 'ubuntu-24.04');
      assert.equal(jobs.gate.if, '${{ always() }}');
      const gatedJobs = gatedEntries(jobs).map(([id]) => id);
      assert.deepEqual([...jobs.gate.needs].sort(), ['changes', ...gatedJobs].sort());
    });
  }
}

test('the ruleset requires the gates and Linux jobs, never a skippable macOS job or matrix', () => {
  const names = new Map();
  for (const file of ['api', 'core', 'desktop-ui', 'desktop-rust', 'studio']) {
    for (const [id, job] of Object.entries(workflow(file).jobs)) names.set(job.name, { file, id, job });
  }
  for (const context of required) {
    const found = names.get(context);
    assert.ok(found, `required check "${context}" does not match any job name`);
    assert.equal(found.job['runs-on'], 'ubuntu-24.04', `"${context}" must not wait for a hosted Mac directly`);
    assert.ok(found.job.if === undefined || found.job.if === '${{ always() }}',
      `"${context}" must not use a conditional skip filter`);
    assert.equal(found.job.strategy, undefined, `"${context}" must not be a matrix job`);
  }
  for (const { gate } of Object.values(gated)) {
    if (gate) assert.ok(required.includes(gate), `${gate} must be required`);
  }
});

test('the changed-suites logic is exercised by the CI contract step on Linux', () => {
  const steps = workflow('desktop-ui').jobs['desktop-ui'].steps;
  assert.ok(steps.some((step) => /ci-gates\.test\.mjs/u.test(step.run ?? '')));
  assert.ok(steps.some((step) => /changed-suites\.test\.mjs/u.test(step.run ?? '')));
});
