import assert from 'node:assert/strict';
import test from 'node:test';
import { diff, normalize } from './test-report-ids.mjs';

const sorted = (...rows) => rows.sort().join('\n');

test('vitest json keeps skips distinct from passes and drops the runner checkout path', () => {
  const json = JSON.stringify({ testResults: [{ name: '/Users/runner/work/exec/exec/ui/a.test.ts', assertionResults: [
    { fullName: 'a works', status: 'passed', duration: 3 }, { fullName: 'a gpu', status: 'pending' }] }] });
  assert.equal(normalize('vitest-json', json), sorted('ui/a.test.ts > a works\tpass\t3', 'ui/a.test.ts > a gpu\tskip\t0'));
});

test('go json reports package-qualified tests only', () => {
  const lines = [{ Action: 'run', Test: 'T' }, { Action: 'pass', Package: 'p', Test: 'T', Elapsed: 0.5 }, { Action: 'pass', Package: 'p' }];
  assert.equal(normalize('go-json', lines.map((l) => JSON.stringify(l)).join('\n')), 'p T\tpass\t500');
});

test('tap output from node:test keeps nested leaves, skips and failures', () => {
  const tap = ['TAP version 13', '# Subtest: suite', '    # Subtest: leaf', '    ok 1 - leaf', '    # Subtest: skipme',
    '    ok 2 - skipme # SKIP gpu', '    1..2', 'ok 1 - suite', '# Subtest: other', 'not ok 2 - other', '1..2'].join('\n');
  assert.equal(normalize('tap', tap), sorted('suite > leaf\tpass\t0', 'suite > skipme\tskip\t0', 'other\tfail\t0'));
});

test('playwright list lines are matched with and without a CI timestamp prefix', () => {
  const line = '  ✓   21 [chromium] › e2e/specs/03.spec.ts:152:3 › Home › deletes (2.7s)';
  const text = `2026-12-05T17:00:00.0000000Z ${line}\n  -   22 [webkit] › e2e/specs/03.spec.ts:9:3 › Home › skipped`;
  assert.equal(normalize('playwright-list', text),
    '[chromium] e2e/specs/03.spec.ts > Home › deletes\tpass\t2700\n[webkit] e2e/specs/03.spec.ts > Home › skipped\tskip\t0'.split('\n').sort().join('\n'));
});

test('diff names tests missing on one side and status changes', () => {
  const d = diff('a\tpass\t1\nb\tpass\t1\nc\tpass\t1', 'a\tpass\t2\nb\tskip\t0\nd\tpass\t1');
  assert.deepEqual([d.onlyA, d.onlyB, d.statusDiffers], [['c'], ['d'], ['b: pass -> skip']]);
});
