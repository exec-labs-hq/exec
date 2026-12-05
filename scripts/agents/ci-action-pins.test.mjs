import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const github = new URL('../../.github/', import.meta.url);

function usedActions(file) {
  const document = parse(readFileSync(new URL(file, github), 'utf8'));
  const jobs = document.jobs ? Object.values(document.jobs) : [{ steps: document.runs?.steps }];
  return jobs.flatMap((job) => (job.steps ?? []).map((step) => step.uses).filter(Boolean));
}

test('every external action is pinned to a full commit SHA', () => {
  const files = [
    ...readdirSync(new URL('workflows/', github)).map((name) => `workflows/${name}`),
    'actions/setup-rust/action.yml',
  ];
  const unpinned = files
    .flatMap((file) => usedActions(file).map((uses) => ({ file, uses })))
    .filter(({ uses }) => !uses.startsWith('./') && !/@[0-9a-f]{40}$/u.test(uses));
  assert.deepEqual(unpinned, [], 'pin by commit SHA and keep the tag in a trailing comment');
});
