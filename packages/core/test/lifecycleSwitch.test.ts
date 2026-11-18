import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { DEFAULT_ON, lifecycleSwitchEnabled, parseSwitch } from '../src/lifecycleSwitch.js';

interface Case {
  raw: string | null;
  defaultOn: boolean;
  expect: 'on' | 'off' | 'invalid';
}

const CASES = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'src', 'exec-protocol', 'lifecycle-switch.cases.json'), 'utf8'),
).cases as Case[];

test('every shared contract case parses the same as the Rust switches', () => {
  assert.ok(CASES.length >= 20, 'the shared table must not be emptied');
  for (const { raw, defaultOn, expect } of CASES) {
    assert.equal(parseSwitch(raw ?? undefined, defaultOn), expect, JSON.stringify({ raw, defaultOn }));
  }
});

test('the environment decides over the shipped default, with one diagnostic per bad name', () => {
  const reports: string[] = [];
  const report = (message: string) => reports.push(message);
  const on = ['EXEC_OPT_TEST_ON'];
  assert.equal(lifecycleSwitchEnabled('EXEC_OPT_TEST_ON', {}, report, on), true);
  assert.equal(lifecycleSwitchEnabled('EXEC_OPT_TEST_ON', { EXEC_OPT_TEST_ON: '0' }, report, on), false);
  assert.equal(lifecycleSwitchEnabled('EXEC_OPT_TEST_OFF', {}, report, on), false);
  assert.equal(lifecycleSwitchEnabled('EXEC_OPT_TEST_OFF', { EXEC_OPT_TEST_OFF: '1' }, report, on), true);
  const bad = { EXEC_OPT_TEST_BAD: 'banana' };
  assert.equal(lifecycleSwitchEnabled('EXEC_OPT_TEST_BAD', bad, report, on), false);
  assert.equal(lifecycleSwitchEnabled('EXEC_OPT_TEST_BAD', bad, report, on), false);
  assert.equal(reports.length, 1);
  assert.match(reports[0] ?? '', /EXEC_OPT_TEST_BAD must be 0 or 1/);
});

test('only qualified switches ship on', () => {
  for (const name of DEFAULT_ON) assert.match(name, /^EXEC_OPT_/);
});
