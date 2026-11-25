import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const names = ['api', 'core', 'desktop-rust', 'desktop-ui', 'studio', 'voice-audio'];
const workflows = Object.fromEntries(names.map((name) => [name,
  parse(readFileSync(`${root}.github/workflows/${name}.yml`, 'utf8')),
]));

for (const name of names) {
  test(`${name} uses the repository's Mac and admits only same-repository PRs`, () => {
    for (const job of Object.values(workflows[name].jobs)) {
      assert.deepEqual(job['runs-on'], ['self-hosted', 'macOS', 'ARM64', 'exec-ci']);
      assert.equal(job.if,
        "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository");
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

  test(`${name} returns results without transferring dependency or build caches`, () => {
    for (const job of Object.values(workflows[name].jobs)) {
      for (const step of job.steps) {
        assert.doesNotMatch(step.uses ?? '', /^actions\/(?:cache(?:\/|@)|upload-artifact@)/,
          'self-hosted jobs must not transfer local cache archives to GitHub');
        if (step.uses?.startsWith('actions/setup-go@')) {
          assert.equal(step.with?.cache, false, 'setup-go enables cache transfers by default');
        }
        if (step.uses?.startsWith('actions/setup-node@')) {
          assert.ok(!step.with?.cache, 'setup-node must use npm caching on disk only');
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

test('desktop UI shares the Mac with other jobs using a bounded parallel worker pool', () => {
  const job = workflows['desktop-ui'].jobs['desktop-ui'];
  const command = job.steps.find((step) => step.run?.startsWith('npm run test:ui'))?.run;
  const budget = Number(command?.match(/\s--maxWorkers=(\d+)$/u)?.[1]);
  assert.ok(budget >= 2 && budget <= 4, 'keep file parallelism within the shared runner budget');
});
