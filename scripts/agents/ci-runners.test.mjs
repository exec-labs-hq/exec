import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const names = ['api', 'core', 'desktop-e2e', 'desktop-rust', 'desktop-ui', 'studio', 'voice-audio'];
// Measured on one commit (PR #56): Core (1,658 tests) and the Go API (680) have identical test IDs and
// outcomes on Linux and macOS. Editor does not (21 WebKit preview tests skip on Linux), so every other
// workflow stays on macOS until a comparison like that one proves a suite portable.
// The Desktop UI app suite (6,280 happy-dom tests) and the Playwright browser suite are portable and run on Linux,
// because hosted Mac runners are scarce and jobs that wait too long are cancelled. The Editor job stays on a Mac:
// its WebKit preview tests and the exec-media helper need macOS.
const linuxSuites = new Set(['api', 'core', 'desktop-e2e']);
// `changes` and `gate` only decide and aggregate, so they are Linux in every workflow.
const linuxJobs = new Set(['changes', 'gate']);
const runnerFor = (name, job) => (linuxSuites.has(name) || linuxJobs.has(job) || (name === 'desktop-ui' && job === 'desktop-ui') ? 'ubuntu-24.04' : 'macos-15');
// Fork pull requests run the same checks. The only `if`s are the change check's skip and the gate's `always()`.
const allowedIf = new Set([undefined, "${{ needs.changes.outputs.run == 'true' }}", '${{ always() }}']);
const workflows = Object.fromEntries(names.map((name) => [name,
  parse(readFileSync(`${root}.github/workflows/${name}.yml`, 'utf8')),
]));

for (const name of names) {
  test(`${name} runs on the right free GitHub-hosted runner and admits fork PRs`, () => {
    for (const [jobId, job] of Object.entries(workflows[name].jobs)) {
      assert.equal(job['runs-on'], runnerFor(name, jobId));
      assert.ok(allowedIf.has(job.if), `unexpected job condition: ${job.if}`);
      assert.equal(job.services, undefined, 'macOS cannot run Actions service containers');
      assert.equal(job.container, undefined, 'macOS cannot run Actions job containers');
      for (const step of job.steps) {
        assert.doesNotMatch(step.run ?? '', /\b(?:apt-get|sha256sum)\b/);
        if (step.uses?.startsWith('actions/checkout@')) {
          assert.equal(step.with?.['persist-credentials'], false);
        }
      }
    }
  });
}

test('API tests retain race coverage inside a disposable database lifecycle', () => {
  const job = workflows.api.jobs.api;
  assert.ok(job.steps.some((step) => step.run ===
    'bash ../../scripts/ci/with-test-postgres.sh go test -race -v ./...'));
  assert.equal(job.env?.DATABASE_URL, undefined, 'never point CI at a persistent database');
});

test('browser installation and UI output use macOS and job-local paths', () => {
  assert.ok(workflows.studio.jobs.studio.steps.some((step) => step.run === 'npx playwright install chromium'));
  assert.ok(workflows['desktop-ui'].jobs['desktop-ui'].steps.some((step) =>
    step.run === 'npm run bundle -- --outDir "$RUNNER_TEMP/exec-desktop-dist" --emptyOutDir'));
});

test('desktop UI uses a bounded parallel worker pool', () => {
  const job = workflows['desktop-ui'].jobs['desktop-ui'];
  const command = job.steps.find((step) => step.run?.startsWith('npm run test:ui'))?.run;
  const budget = Number(command?.match(/\s--maxWorkers=(\d+)$/u)?.[1]);
  assert.ok(budget >= 2 && budget <= 4, 'keep file parallelism within the hosted runner budget');
});

function matrixFanout(name, jobId, strategy) {
  if (!strategy?.matrix) return 1;
  const { matrix } = strategy;
  assert.ok(matrix && typeof matrix === 'object' && !Array.isArray(matrix),
    `${name}.${jobId}: matrix must be a static object so runner fanout can be budgeted`);
  assert.equal(matrix.include, undefined, `${name}.${jobId}: update matrixFanout before adding matrix.include`);
  assert.equal(matrix.exclude, undefined, `${name}.${jobId}: update matrixFanout before adding matrix.exclude`);
  const axes = Object.values(matrix);
  assert.ok(axes.length > 0 && axes.every((axis) => Array.isArray(axis) && axis.length > 0),
    `${name}.${jobId}: every matrix axis must be a non-empty array`);
  return axes.reduce((product, axis) => product * axis.length, 1);
}

function peakConcurrentMacRunners(name, jobs) {
  const macIds = Object.entries(jobs).filter(([, job]) => job['runs-on'] === 'macos-15').map(([id]) => id);
  const macSet = new Set(macIds);
  const ancestors = new Map();
  const ancestorsOf = (id, trail = new Set()) => {
    if (ancestors.has(id)) return ancestors.get(id);
    assert.ok(!trail.has(id), `${name}: cycle in job needs involving ${id}`);
    trail.add(id);
    const deps = (Array.isArray(jobs[id].needs) ? jobs[id].needs : [jobs[id].needs]).filter((dep) => macSet.has(dep));
    const result = new Set(deps);
    for (const dep of deps) for (const anc of ancestorsOf(dep, trail)) result.add(anc);
    ancestors.set(id, result);
    return result;
  };
  for (const id of macIds) ancestorsOf(id);
  const weights = macIds.map((id) => matrixFanout(name, id, jobs[id].strategy));
  // Exact maximum-weight antichain: the true peak number of macOS jobs that can execute concurrently in the DAG.
  let best = 0;
  const search = (index, chosen, total) => {
    if (total > best) best = total;
    if (index === macIds.length) return;
    const id = macIds[index];
    const independent = chosen.every((other) => !ancestors.get(id).has(other) && !ancestors.get(other).has(id));
    if (independent) search(index + 1, [...chosen, id], total + weights[index]);
    search(index + 1, chosen, total);
  };
  search(0, [], 0);
  return best;
}

test('peak concurrent macOS runner burst across PR workflows stays bounded to prevent queue starvation', () => {
  let concurrentMacRunners = 0;
  for (const name of names) {
    concurrentMacRunners += peakConcurrentMacRunners(name, workflows[name].jobs);
  }
  assert.ok(concurrentMacRunners <= 5,
    `expected <= 5 peak concurrent macos-15 runners across PR workflows, got ${concurrentMacRunners}`);
});
