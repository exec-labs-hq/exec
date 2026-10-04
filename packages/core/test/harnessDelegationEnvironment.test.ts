import assert from 'node:assert/strict';
import test from 'node:test';
import { delimiter } from 'node:path';

import { delegationEnvironmentForChild } from '../src/harness-host/transport/delegationEnvironment.js';

test('maps only the daemon-issued worker variables into a child environment', () => {
  assert.deepEqual(
    delegationEnvironmentForChild({
      capability: 'signed-worker-capability',
      daemonEndpoint: '/private/tmp/execd.sock',
      execctlDirectory: '/Applications/Exec.app/Contents/MacOS',
      runDir: '/workspace/.exec/runs/run-1/workers/worker-1',
      runId: 'run-1',
      planningDirectory: '/workspace/.exec/plans/EXE-12-add-oauth',
      workerId: 'worker-1',
      generation: 2,
    }, '/usr/bin:/bin'),
    {
      EXEC_DELEGATION_CAP: 'signed-worker-capability',
      EXEC_DAEMON_ENDPOINT: '/private/tmp/execd.sock',
      EXEC_RUN_DIR: '/workspace/.exec/runs/run-1/workers/worker-1',
      EXEC_RUN_ID: 'run-1',
      EXEC_PLANNING_DIR: '/workspace/.exec/plans/EXE-12-add-oauth',
      EXEC_WORKER_ID: 'worker-1',
      EXEC_WORKER_GENERATION: '2',
      PATH: ['/Applications/Exec.app/Contents/MacOS', '/usr/bin:/bin'].join(delimiter),
    },
  );
});

test('refuses malformed or relative worker launch values', () => {
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap', daemonEndpoint: 'relative.sock',
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap\0bad', daemonEndpoint: '/private/tmp/execd.sock',
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap',
    daemonEndpoint: '/private/tmp/execd.sock',
    runDir: '/workspace/.exec/runs/run-1/workers/worker-1',
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap',
    daemonEndpoint: '/private/tmp/execd.sock',
    runDir: 'relative',
    runId: 'run-1',
    workerId: 'worker-1',
    generation: 1,
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap',
    daemonEndpoint: '/private/tmp/execd.sock',
    runDir: '/workspace/.exec/runs/run-1/workers/worker-1',
    runId: 'run-1',
    workerId: 'worker-1',
    generation: 0,
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap',
    daemonEndpoint: '/private/tmp/execd.sock',
    planningDirectory: 'relative',
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap',
    daemonEndpoint: '/private/tmp/execd.sock',
    runDir: '/workspace/.exec/runs/run-1/workers/worker-1',
    runId: 'run-1',
    workerId: 'worker-1',
    generation: 1,
    worker: { workerId: 'worker-1', generation: 1 },
    planningDirectory: '/workspace/.exec/plans/EXE-12-add-oauth',
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap',
    daemonEndpoint: '/private/tmp/execd.sock',
    runDir: '/workspace/.exec/runs/run-1/workers/root',
    runId: 'run-1',
    workerId: 'root',
    generation: 1,
    planningDirectory: '/workspace/.exec/goals/add-oauth/runs/run-1/planning',
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap',
    daemonEndpoint: '/private/tmp/execd.sock',
    runDir: '/workspace/.exec/runs/run-1/workers/root',
    runId: 'run-1',
    workerId: 'root',
    generation: 1,
    planningDirectory: '/workspace/elsewhere/planning',
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap',
    daemonEndpoint: '/private/tmp/execd.sock',
    runDir: '/workspace/.exec/runs/run-1/workers/root',
    runId: 'run-1',
    workerId: 'root',
    generation: 1,
    planningDirectory: '/workspace/.exec/plans/EXE-12-add-oauth/../EXE-13-other',
  }, '/usr/bin'));
});

test('accepts only a committed plan folder as the planning directory', () => {
  const root = {
    capability: 'cap',
    daemonEndpoint: '/private/tmp/execd.sock',
    runDir: '/workspace/.exec/runs/run-1/workers/root',
    runId: 'run-1',
    workerId: 'root',
    generation: 1,
  };
  for (const planningDirectory of [
    '/workspace/.exec/plans/EXE-1-a',
    '/workspace/.exec/plans/EXE-123456789-add-oauth-device-flow',
  ]) {
    assert.equal(
      delegationEnvironmentForChild({ ...root, planningDirectory }, '/usr/bin')?.EXEC_PLANNING_DIR,
      planningDirectory,
    );
  }
  for (const planningDirectory of [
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
    '/workspace/.exec/goals/add-oauth/runs/run-1/planning',
  ]) {
    assert.throws(
      () => delegationEnvironmentForChild({ ...root, planningDirectory }, '/usr/bin'),
      /Invalid worker planning directory/,
      planningDirectory,
    );
  }
});
