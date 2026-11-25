import assert from 'node:assert/strict';
import test from 'node:test';

import {
  daemonPattern,
  listDaemonPids,
  listDirectDevelopmentPids,
  listSupervisorPids,
  parseArguments,
  stopDaemonProcesses,
  stopForegroundDevSupervisors,
  stopLocalDevelopment,
  supervisorPattern,
} from './stop-dev-supervisors.mjs';

/** A kill stub whose processes exit after a given number of SIGTERM polls, and
 * (optionally) never exit unless forced, so tests can drive SIGTERM -> SIGKILL. */
function killStub({ termExitsAfter = new Map(), killExitsAfter = new Map() } = {}) {
  const signals = [];
  const state = new Map();
  const kill = (pid, signal) => {
    if (signal === 'SIGTERM' || signal === 'SIGKILL') {
      signals.push(`${signal} ${pid}`);
      const budget = signal === 'SIGKILL' ? killExitsAfter.get(pid) : termExitsAfter.get(pid);
      // A missing budget means the process ignores that signal entirely, so a
      // missing SIGKILL budget models a zombie/foreign process that outlives it.
      state.set(pid, { signal, remaining: budget ?? Infinity });
      return;
    }
    if (signal === 0) {
      const entry = state.get(pid);
      if (!entry) return; // never signalled yet -> treat as alive
      if (entry.remaining <= 0) {
        const error = new Error('gone');
        error.code = 'ESRCH';
        throw error;
      }
      entry.remaining -= 1;
    }
  };
  return { kill, signals };
}

test('direct development discovery requires this checkout for API and Vite listeners', async () => {
  const root = '/tmp/exec';
  const app = '/tmp/exec/apps/desktop/src-tauri/target/debug/app-native';
  const pids = await listDirectDevelopmentPids(root, {
    execFileFn: async (_command, args) => {
      if (args.includes('-iTCP:8080')) return { stdout: '101\n' };
      if (args.includes('-iTCP:5173')) return { stdout: '202\n303\n' };
      if (args.includes(app)) return { stdout: '404\n' };
      if (args.includes('/tmp/exec/.exec/dev-build/desktop/debug/app-native')) return { stdout: '405\n' };
      if (args.includes('101')) return { stdout: 'p101\nfcwd\nn/tmp/exec/services/api\n' };
      if (args.includes('202')) return { stdout: 'p202\nfcwd\nn/tmp/another-checkout/apps/desktop\n' };
      if (args.includes('303')) return { stdout: 'p303\nfcwd\nn/tmp/exec/apps/desktop\n' };
      throw new Error(`unexpected lookup: ${args.join(' ')}`);
    },
    readFileFn: async () => 'EXEC_API_PORT=8080\n',
  });

  assert.deepEqual(pids, [101, 303, 404, 405]);
});

test('supervisor discovery is scoped to the current checkout path', () => {
  const pattern = supervisorPattern('/tmp/exec [one]');
  assert.equal(pattern, '/tmp/exec \\[one\\]/scripts/dev/dev-supervisor\\.mjs([[:space:]]|$)');
});

test('engine discovery matches only this checkout build output and staged sidecars', async () => {
  const pattern = new RegExp(daemonPattern('/tmp/exec [one]').replace('[[:space:]]', '\\s'));
  assert.match('/tmp/exec [one]/apps/desktop/src-tauri/target/debug/execd serve', pattern);
  assert.match('/tmp/exec [one]/.exec/dev-build/desktop/debug/execd serve', pattern);
  assert.match('/tmp/exec [one]/apps/desktop/src-tauri/binaries/execd-aarch64-apple-darwin serve', pattern);
  assert.doesNotMatch('/tmp/exec [one]/apps/desktop/src-tauri/target/qa/debug/execd serve', pattern);
  assert.doesNotMatch('/tmp/exec [one]/apps/desktop/src-tauri/binaries/qa/execd-aarch64-apple-darwin serve', pattern);
  let invocation;
  const pids = await listDaemonPids('/tmp/exec', {
    execFileFn: async (...args) => {
      invocation = args;
      return { stdout: '501\n502\n501\n' };
    },
  });
  assert.deepEqual(invocation[1], ['-f', daemonPattern('/tmp/exec')]);
  assert.deepEqual(pids, [501, 502]);
});

test('engine discovery treats pgrep no-match as an empty list', async () => {
  const pids = await listDaemonPids('/tmp/exec', {
    execFileFn: async () => {
      const error = new Error('no matches');
      error.code = 1;
      throw error;
    },
  });
  assert.deepEqual(pids, []);
});

test('supervisor discovery treats pgrep no-match as an empty list', async () => {
  const pids = await listSupervisorPids('/tmp/exec', {
    execFileFn: async () => {
      const error = new Error('no matches');
      error.code = 1;
      throw error;
    },
  });
  assert.deepEqual(pids, []);
});

test('stopping with no matches succeeds without signaling', async () => {
  const calls = [];
  const messages = [];
  const result = await stopForegroundDevSupervisors({
    root: '/tmp/exec',
    listPids: async () => [],
    kill: (...args) => calls.push(args),
    write: (line) => messages.push(line),
  });

  assert.deepEqual(result, { matchedPids: [], exitedPids: [], forcedPids: [], survivedPids: [] });
  assert.deepEqual(calls, []);
  assert.deepEqual(messages, ['[stop] no foreground make dev supervisors found']);
});

test('a process that exits on SIGTERM is never forced', async () => {
  const messages = [];
  const { kill, signals } = killStub({ termExitsAfter: new Map([[101, 1], [202, 2]]) });
  let time = 0;
  const result = await stopForegroundDevSupervisors({
    root: '/tmp/exec',
    listPids: async () => [101, 202],
    kill,
    write: (line) => messages.push(line),
    now: () => time,
    sleepFn: async () => { time += 10; },
    deadlineMs: 100,
    pollIntervalMs: 10,
  });

  assert.deepEqual(signals, ['SIGTERM 101', 'SIGTERM 202']);
  assert.deepEqual(result, { matchedPids: [101, 202], exitedPids: [101, 202], forcedPids: [], survivedPids: [] });
  assert.deepEqual(messages, [
    '[stop] stopping 2 foreground make dev supervisors: 101, 202',
    '[stop] foreground make dev supervisors stopped',
  ]);
});

test('a process that ignores SIGTERM is escalated to SIGKILL and still stopped', async () => {
  const messages = [];
  // 101 ignores SIGTERM (never exits) but dies on SIGKILL; make stop must converge.
  const { kill, signals } = killStub({ killExitsAfter: new Map([[101, 1]]) });
  let time = 0;
  const result = await stopForegroundDevSupervisors({
    root: '/tmp/exec',
    listPids: async () => [101],
    kill,
    write: (line) => messages.push(line),
    now: () => time,
    sleepFn: async () => { time += 10; },
    deadlineMs: 30,
    pollIntervalMs: 10,
    forceGraceMs: 30,
  });

  assert.deepEqual(signals, ['SIGTERM 101', 'SIGKILL 101']);
  assert.deepEqual(result, { matchedPids: [101], exitedPids: [101], forcedPids: [101], survivedPids: [] });
  assert.deepEqual(messages, [
    '[stop] stopping 1 foreground make dev supervisor: 101',
    '[stop] foreground make dev supervisor did not exit on SIGTERM; forcing: 101',
    '[stop] foreground make dev supervisor stopped',
  ]);
});

test('a process that outlives SIGKILL is reported, not thrown', async () => {
  const messages = [];
  const { kill } = killStub(); // ignores both SIGTERM and SIGKILL
  let time = 0;
  const result = await stopDaemonProcesses({
    root: '/tmp/exec',
    listPids: async () => [909],
    kill,
    write: (line) => messages.push(line),
    now: () => time,
    sleepFn: async () => { time += 10; },
    deadlineMs: 20,
    pollIntervalMs: 10,
    forceGraceMs: 20,
  });

  assert.deepEqual(result, { matchedPids: [909], exitedPids: [], forcedPids: [909], survivedPids: [909] });
  assert.ok(messages.some((line) => line.includes('still present after SIGKILL')));
});

test('local stop runs every phase and reaps the orphaned engine last', async () => {
  const events = [];
  const messages = [];
  const { kill } = killStub({ termExitsAfter: new Map([[101, 1], [202, 1], [303, 1], [501, 1]]) });
  const result = await stopLocalDevelopment({
    root: '/tmp/exec',
    listSupervisorPidsFn: async () => { events.push('supervisors'); return [101]; },
    listDirectPids: async () => { events.push('direct'); return [202, 303]; },
    listDaemonPidsFn: async () => { events.push('engine'); return [501]; },
    kill,
    write: (line) => messages.push(line),
    now: () => 0,
    sleepFn: async () => {},
    deadlineMs: 100,
    pollIntervalMs: 10,
  });

  assert.deepEqual(events, ['supervisors', 'direct', 'engine']);
  assert.deepEqual(result, {
    matchedPids: [101, 202, 303, 501],
    exitedPids: [101, 202, 303, 501],
    forcedPids: [],
    survivedPids: [],
  });
  assert.ok(messages.includes('[stop] stopping 1 local engine process: 501'));
  assert.ok(messages.includes('[stop] local engine process stopped'));
});

test('argument parsing requires an explicit checkout root', () => {
  assert.deepEqual(parseArguments(['--root', '/tmp/exec']), { root: '/tmp/exec' });
  assert.throws(() => parseArguments([]), /usage/);
  assert.throws(() => parseArguments(['--root']), /usage/);
  assert.throws(() => parseArguments(['--root', 'relative/path']), /usage/);
});
