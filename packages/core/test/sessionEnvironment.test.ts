import assert from 'node:assert/strict';
import test from 'node:test';

import { sessionEnvironmentForChild } from '../src/harness-host/transport/sessionEnvironment.js';

test('a plan directory is the only variable a child receives', () => {
  assert.deepEqual(
    sessionEnvironmentForChild({ directory: '/workspace/.exec/plans/EXE-12-add-oauth' }),
    { EXEC_PLANNING_DIR: '/workspace/.exec/plans/EXE-12-add-oauth' },
  );
});

test('no environment is returned when nothing was issued', () => {
  assert.equal(sessionEnvironmentForChild(undefined), undefined);
});

test('accepts only a committed plan folder as the planning directory', () => {
  for (const directory of [
    '/workspace/.exec/plans/EXE-1-a',
    '/workspace/.exec/plans/EXE-123456789-add-oauth-device-flow',
  ]) {
    assert.equal(
      sessionEnvironmentForChild({ directory })?.EXEC_PLANNING_DIR,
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
      () => sessionEnvironmentForChild({ directory }),
      /Invalid planning directory/,
      directory,
    );
  }
});
