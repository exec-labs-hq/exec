import assert from 'node:assert/strict';
import test from 'node:test';

import { sessionEnvironmentForChild } from '../src/harness-host/transport/sessionEnvironment.js';

const delegation = {
  capability: 'cap',
  daemonEndpoint: '/private/tmp/execd.sock',
  runDir: '/workspace/.exec/runs/run-1/workers/root',
  runId: 'run-1',
  workerId: 'root',
  generation: 1,
};

test('a plan directory needs no delegation, Run, or file identity', () => {
  assert.deepEqual(
    sessionEnvironmentForChild({ planning: { directory: '/workspace/.exec/plans/EXE-12-add-oauth' } }, '/usr/bin'),
    { EXEC_PLANNING_DIR: '/workspace/.exec/plans/EXE-12-add-oauth' },
  );
});

test('delegation and planning variables are merged into one environment', () => {
  const environment = sessionEnvironmentForChild({
    delegation,
    planning: { directory: '/workspace/.exec/plans/EXE-12-add-oauth' },
  }, '/usr/bin');
  assert.equal(environment?.EXEC_DELEGATION_CAP, 'cap');
  assert.equal(environment?.EXEC_RUN_ID, 'run-1');
  assert.equal(environment?.EXEC_PLANNING_DIR, '/workspace/.exec/plans/EXE-12-add-oauth');
});

test('no environment is returned when nothing was issued', () => {
  assert.equal(sessionEnvironmentForChild({}, '/usr/bin'), undefined);
});

test('accepts only a committed plan folder as the planning directory', () => {
  for (const directory of [
    '/workspace/.exec/plans/EXE-1-a',
    '/workspace/.exec/plans/EXE-123456789-add-oauth-device-flow',
  ]) {
    assert.equal(
      sessionEnvironmentForChild({ planning: { directory } }, '/usr/bin')?.EXEC_PLANNING_DIR,
      directory,
    );
  }
  for (const directory of [
    'relative',
    '/workspace/.exec/plans/EXE-0-x',
    '/workspace/.exec/plans/EXE-042-x',
    '/workspace/.exec/plans/EXE-1234567890-x',
    '/workspace/.exec/plans/exe-1-x',
    '/workspace/.exec/plans/EXE-1-Upper',
    '/workspace/.exec/plans/EXE-1-a_b',
    '/workspace/.exec/plans/EXE-12',
    `/workspace/.exec/plans/EXE-1-${'a'.repeat(41)}`,
    '/workspace/.exec/plans/EXE-1-a/extra',
    '/workspace/.exec/plan/EXE-1-a',
    '/workspace/plans/EXE-1-a',
    '/workspace/.exec/plans/EXE-12-add-oauth/../EXE-13-other',
    '/workspace/.exec/goals/add-oauth/runs/run-1/planning',
  ]) {
    assert.throws(
      () => sessionEnvironmentForChild({ planning: { directory } }, '/usr/bin'),
      /Invalid planning directory/,
      directory,
    );
  }
});
