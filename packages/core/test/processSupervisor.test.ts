import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runProcess } from '../src/reliability/processSupervisor.js';

const cwd = process.cwd();
const quickPolicy = {
  inactivityTimeoutMs: 2_000,
  hardTimeoutMs: 5_000,
  cancelGraceMs: 50,
  reapTimeoutMs: 500,
  outputLimitBytes: 1024,
};

test('captures success and nonzero exit as one terminal result', async () => {
  const success = await runProcess({
    program: process.execPath,
    args: ['-e', 'process.stdout.write("ok")'],
    cwd,
    policy: quickPolicy,
  });
  assert.equal(success.terminalState, 'succeeded');
  assert.equal(success.stdout, 'ok');

  const failure = await runProcess({
    program: process.execPath,
    args: ['-e', 'process.stderr.write("no"); process.exit(7)'],
    cwd,
    policy: quickPolicy,
  });
  assert.equal(failure.terminalState, 'failed');
  assert.equal(failure.exitCode, 7);
  assert.equal(failure.stderr, 'no');
});

test('drains unlimited producer output while retaining only bounded tails', async () => {
  const result = await runProcess({
    program: process.execPath,
    args: ['-e', 'for(let i=0;i<20000;i++) process.stdout.write("abcdefghij")'],
    cwd,
    policy: { ...quickPolicy, outputLimitBytes: 257 },
  });
  assert.equal(result.terminalState, 'succeeded');
  assert.equal(Buffer.byteLength(result.stdout), 257);
  assert.equal(result.stdoutTruncated, true);
});

test('meaningful output refreshes inactivity but hard deadline remains authoritative', async () => {
  const result = await runProcess({
    program: process.execPath,
    // Write immediately so process startup cannot consume the complete
    // inactivity budget on a loaded machine. The larger gap also keeps this
    // contract test about timer semantics rather than event-loop scheduling.
    args: ['-e', 'process.stdout.write("."); setInterval(() => process.stdout.write("."), 25)'],
    cwd,
    policy: {
      inactivityTimeoutMs: 300,
      hardTimeoutMs: 800,
      cancelGraceMs: 25,
      reapTimeoutMs: 250,
      outputLimitBytes: 128,
    },
  });
  assert.equal(result.terminalState, 'timed_out');
  assert.equal(result.timedOutBy, 'hard');
});

test('silent process reaches inactivity timeout and is reaped', async () => {
  const result = await runProcess({
    program: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    cwd,
    policy: {
      inactivityTimeoutMs: 80,
      hardTimeoutMs: 2_000,
      cancelGraceMs: 25,
      reapTimeoutMs: 250,
      outputLimitBytes: 128,
    },
  });
  assert.equal(result.terminalState, 'timed_out');
  assert.equal(result.timedOutBy, 'inactivity');
});

test('abort terminates descendants rather than only the direct child', { skip: process.platform === 'win32' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "exec-process-test-"));
  const marker = join(directory, 'descendant-survived');
  const controller = new AbortController();
  const script = `
    const { spawn } = require('node:child_process');
    spawn(process.execPath, ['-e', ${JSON.stringify(`setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 500)`) }], { stdio: 'ignore' });
    setInterval(() => {}, 1000);
  `;
  const pending = runProcess({
    program: process.execPath,
    args: ['-e', script],
    cwd,
    signal: controller.signal,
    policy: quickPolicy,
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  controller.abort();
  const result = await pending;
  assert.equal(result.terminalState, 'cancelled');
  await new Promise((resolve) => setTimeout(resolve, 650));
  await assert.rejects(readFile(marker));
  await rm(directory, { recursive: true, force: true });
});

test('already-aborted work never spawns', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await runProcess({
    program: 'definitely-not-a-real-command',
    cwd,
    signal: controller.signal,
    policy: quickPolicy,
  });
  assert.equal(result.terminalState, 'cancelled');
});
