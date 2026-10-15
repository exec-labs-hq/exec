import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { runProcess } from '../src/reliability/processSupervisor.js';

const cwd = process.cwd();
const quickPolicy = {
  inactivityTimeoutMs: 2_000,
  hardTimeoutMs: 5_000,
  cancelGraceMs: 50,
  reapTimeoutMs: 500,
  outputLimitBytes: 1024,
};
const timerPolicy = {
  inactivityTimeoutMs: 300,
  hardTimeoutMs: 800,
  cancelGraceMs: 25,
  reapTimeoutMs: 250,
  outputLimitBytes: 128,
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

function timerProcess(t: TestContext) {
  const child = new childProcess.ChildProcess();
  // No numeric PID or OS signal; real child/group cleanup is covered below.
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const spawn = t.mock.method(childProcess, 'spawn', () => child);
  syncBuiltinESMExports();
  t.after(() => { spawn.mock.restore(); syncBuiltinESMExports(); });
  return child;
}

test('meaningful output refreshes inactivity but hard deadline remains authoritative', async (t) => {
  const child = timerProcess(t);
  const pending = runProcess({
    program: process.execPath,
    cwd,
    policy: timerPolicy,
  });
  child.stdout!.emit('data', Buffer.from('.'));
  t.mock.timers.tick(250);
  child.stdout!.emit('data', Buffer.from('.'));
  t.mock.timers.tick(250);
  child.stderr!.emit('data', Buffer.from('.'));
  t.mock.timers.tick(250);
  child.stdout!.emit('data', Buffer.from('.'));
  t.mock.timers.tick(50);
  child.emit('close', null, 'SIGTERM');
  const result = await pending;
  assert.equal(result.terminalState, 'timed_out');
  assert.equal(result.timedOutBy, 'hard');
  assert.equal(result.durationMs, 800);
  assert.equal(result.stdout, '...');
  assert.equal(result.stderr, '.');
});

test('first output after 300 ms legitimately reaches inactivity before the hard deadline', async (t) => {
  const child = timerProcess(t);
  const pending = runProcess({ program: process.execPath, cwd, policy: timerPolicy });
  t.mock.timers.tick(301);
  child.stdout!.emit('data', Buffer.from('.'));
  child.emit('close', null, 'SIGTERM');
  const result = await pending;
  assert.equal(result.terminalState, 'timed_out');
  assert.equal(result.timedOutBy, 'inactivity');
  assert.equal(result.durationMs, 301);
});

test('empty output does not refresh inactivity', async (t) => {
  const child = timerProcess(t);
  const pending = runProcess({ program: process.execPath, cwd, policy: timerPolicy });
  t.mock.timers.tick(200);
  child.stdout!.emit('data', Buffer.alloc(0));
  child.stderr!.emit('data', Buffer.alloc(0));
  t.mock.timers.tick(100);
  child.emit('close', null, 'SIGTERM');
  const result = await pending;
  assert.equal(result.timedOutBy, 'inactivity');
  assert.equal(result.durationMs, 300);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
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
