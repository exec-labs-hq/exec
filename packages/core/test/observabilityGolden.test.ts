import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const goldenDirectory = join(dirname(fileURLToPath(import.meta.url)), 'golden/observability');

async function golden(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(goldenDirectory, name), 'utf8')) as Record<string, unknown>;
}

test('v0 fatal evidence goldens retain the required join identity', async () => {
  const crash = await golden('crash-record.v0.json');
  const running = await golden('running.v0.json');
  const previous = await golden('previous-run-unclean.v0.json');

  for (const value of [crash, running]) {
    assert.equal(value.schema_version, 0);
    assert.equal(typeof value.sequence, 'number');
    const build = value.build as Record<string, unknown>;
    const process = value.process as Record<string, unknown>;
    for (const field of ['app_version', 'commit_sha', 'channel', 'os', 'os_version', 'arch']) {
      assert.equal(typeof build[field], 'string', `missing build.${field}`);
    }
    for (const field of ['epoch', 'pid', 'parent_pid', 'started_at']) {
      assert.notEqual(process[field], undefined, `missing process.${field}`);
    }
  }

  assert.equal(previous.kind, 'previous_run.unclean');
  assert.equal(previous.prior_epoch, (crash.process as Record<string, unknown>).epoch);
  assert.deepEqual(previous.prior_build, crash.build);
  assert.deepEqual(previous.prior_process, crash.process);
  assert.equal(typeof previous.observed_at_ms, 'number');
  assert.equal(previous.signal, null);
});

test('session operation golden contains only the allowlisted outcome fields', async () => {
  const outcome = await golden('harness-session-operation.v1.json');
  assert.equal(outcome.kind, 'harness.session_operation');
  assert.deepEqual(outcome.correlation, { request_id: 'r42' });
  assert.deepEqual(outcome.attributes, {
    operation: 'session.resume',
    outcome_code: 'identity_conflict',
    duration_ms: 17,
  });
  assert.equal(JSON.stringify(outcome).includes('sessionId'), false);
  assert.equal(JSON.stringify(outcome).includes('worktreePath'), false);
});
