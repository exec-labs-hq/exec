import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DevelopmentStopTimeoutError,
  listDirectDevelopmentPids,
  listSupervisorPids,
  parseArguments,
  stopLocalDevelopment,
  stopForegroundDevSupervisors,
  supervisorPattern,
} from './stop-dev-supervisors.mjs';

test('direct development discovery requires this checkout for API and Vite listeners', async () => {
  const root = '/tmp/exec';
  const app = '/tmp/exec/apps/desktop/src-tauri/target/debug/app-native';
  const pids = await listDirectDevelopmentPids(root, {
    execFileFn: async (_command, args) => {
      if (args.includes('-iTCP:8080')) return { stdout: '101\n' };
      if (args.includes('-iTCP:5173')) return { stdout: '202\n303\n' };
      if (args.includes(app)) return { stdout: '404\n' };
      if (args.includes('101')) return { stdout: 'p101\nfcwd\nn/tmp/exec/services/api\n' };
      if (args.includes('202')) return { stdout: 'p202\nfcwd\nn/tmp/another-checkout/apps/desktop\n' };
      if (args.includes('303')) return { stdout: 'p303\nfcwd\nn/tmp/exec/apps/desktop\n' };
      throw new Error(`unexpected lookup: ${args.join(' ')}`);
    },
    readFileFn: async () => 'EXEC_API_PORT=8080\n',
  });

  assert.deepEqual(pids, [101, 303, 404]);
});

test('supervisor discovery is scoped to the current checkout path', () => {
  const pattern = supervisorPattern('/tmp/exec [one]');
  assert.equal(pattern, '/tmp/exec \\[one\\]/scripts/dev-supervisor\\.mjs([[:space:]]|$)');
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

test('supervisor discovery passes a checkout-scoped pattern to pgrep and deduplicates PIDs', async () => {
  let invocation;
  const pids = await listSupervisorPids('/tmp/exec [one]', {
    execFileFn: async (...args) => {
      invocation = args;
      return { stdout: '101\n202\n101\n' };
    },
  });

  assert.deepEqual(invocation, [
    'pgrep',
    ['-f', '/tmp/exec \\[one\\]/scripts/dev-supervisor\\.mjs([[:space:]]|$)'],
    { encoding: 'utf8', timeout: 5_000, maxBuffer: 64 * 1024 },
  ]);
  assert.deepEqual(pids, [101, 202]);
});

test('stopping with no foreground supervisors succeeds without signaling', async () => {
  const calls = [];
  const messages = [];
  const result = await stopForegroundDevSupervisors({
    root: '/tmp/exec',
    listPids: async () => [],
    kill: (...args) => calls.push(args),
    write: (line) => messages.push(line),
  });

  assert.deepEqual(result, { matchedPids: [], exitedPids: [], timedOutPids: [] });
  assert.deepEqual(calls, []);
  assert.deepEqual(messages, ['[stop] no foreground make dev supervisors found']);
});

test('stopping signals every matched supervisor then waits for all to exit', async () => {
  const signals = [];
  const messages = [];
  const liveness = new Map([[101, 1], [202, 2]]);
  let time = 0;
  const kill = (pid, signal) => {
    if (signal === 'SIGTERM') signals.push(pid);
    if (signal === 0) {
      const remaining = liveness.get(pid) ?? 0;
      if (remaining === 0) {
        const error = new Error('gone');
        error.code = 'ESRCH';
        throw error;
      }
      liveness.set(pid, remaining - 1);
    }
  };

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

  assert.deepEqual(signals, [101, 202]);
  assert.deepEqual(result, { matchedPids: [101, 202], exitedPids: [101, 202], timedOutPids: [] });
  assert.deepEqual(messages, [
    '[stop] stopping 2 foreground make dev supervisors: 101, 202',
    '[stop] foreground make dev supervisors stopped',
  ]);
});

test('a supervisor that exceeds the deadline blocks Docker teardown', async () => {
  let time = 0;
  await assert.rejects(
    stopForegroundDevSupervisors({
      root: '/tmp/exec',
      listPids: async () => [101],
      kill: (_pid, signal) => {
        if (signal === 0) return;
      },
      write: () => {},
      now: () => time,
      sleepFn: async () => { time += 10; },
      deadlineMs: 10,
      pollIntervalMs: 10,
    }),
    (error) => error instanceof DevelopmentStopTimeoutError && error.pids[0] === 101,
  );
});

test('local stop waits for supervisors before it discovers direct development processes', async () => {
  const events = [];
  const messages = [];
  const terminated = new Set();
  const result = await stopLocalDevelopment({
    root: '/tmp/exec',
    listSupervisorPidsFn: async () => {
      events.push('list supervisors');
      return [101];
    },
    listDirectPids: async () => {
      events.push('list direct');
      assert.deepEqual(events, ['list supervisors', 'SIGTERM 101', 'list direct']);
      return [202, 303];
    },
    kill: (pid, signal) => {
      if (signal === 'SIGTERM') {
        events.push(`SIGTERM ${pid}`);
        terminated.add(pid);
        return;
      }
      if (signal === 0 && terminated.has(pid)) {
        const error = new Error('gone');
        error.code = 'ESRCH';
        throw error;
      }
    },
    write: (line) => messages.push(line),
  });

  assert.deepEqual(events, [
    'list supervisors',
    'SIGTERM 101',
    'list direct',
    'SIGTERM 202',
    'SIGTERM 303',
  ]);
  assert.deepEqual(result, {
    matchedPids: [101, 202, 303],
    exitedPids: [101, 202, 303],
    timedOutPids: [],
  });
  assert.deepEqual(messages, [
    '[stop] stopping 1 foreground make dev supervisor: 101',
    '[stop] foreground make dev supervisor stopped',
    '[stop] stopping 2 direct local development processes: 202, 303',
    '[stop] direct local development processes stopped',
  ]);
});

test('argument parsing requires an explicit checkout root', () => {
  assert.deepEqual(parseArguments(['--root', '/tmp/exec']), { root: '/tmp/exec' });
  assert.throws(() => parseArguments([]), /usage/);
  assert.throws(() => parseArguments(['--root']), /usage/);
  assert.throws(() => parseArguments(['--root', 'relative/path']), /usage/);
});
