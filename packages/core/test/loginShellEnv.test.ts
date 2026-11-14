/**
 * REV-010 / REV-011 regressions for the login-shell environment cache.
 *
 * The tests only use APIs that exist both before and after the fix
 * (`readUserShellEnvVar`, `augmentedCliPath`, `invalidateLoginShellEnvCache`);
 * `prepareLoginShellEnvironment` is used when present so the same assertions
 * replay against the pre-fix module.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { HarnessHost } from '../src/harness-host/host.js';
import * as shellEnv from '../src/harness-host/transport/loginShellEnv.js';

const { augmentedCliPath, invalidateLoginShellEnvCache, readUserShellEnvVar } = shellEnv;
const prepare = (shellEnv as { prepareLoginShellEnvironment?: (o: { shell: string }) => Promise<void> })
  .prepareLoginShellEnvironment;

const ENV_OUT = "printf '__EXEC_SHELL_ENV_START__=\\0PATH=/nvm/bin:/usr/bin\\0FOO_KEY=bar\\0'";

function fakeShell(body: (dir: string) => string): { shell: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'exec-fake-shell-'));
  const shell = join(dir, 'fake-shell');
  writeFileSync(shell, `#!/bin/sh\necho x >> "${dir}/calls"\n${body(dir)}\n`);
  chmodSync(shell, 0o755);
  return { shell, dir };
}
const callCount = (dir: string): number =>
  existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').length : 0;

/** Points the module at a fake login shell, outside the test-runner no-probe guard. */
async function withFakeShell<T>(shell: string, run: () => Promise<T>): Promise<T> {
  const saved = { SHELL: process.env.SHELL, ctx: process.env.NODE_TEST_CONTEXT, path: process.env.PATH, now: Date.now };
  process.env.SHELL = shell;
  delete process.env.NODE_TEST_CONTEXT;
  invalidateLoginShellEnvCache();
  try {
    return await run();
  } finally {
    process.env.SHELL = saved.SHELL;
    if (saved.ctx !== undefined) process.env.NODE_TEST_CONTEXT = saved.ctx;
    process.env.PATH = saved.path;
    Date.now = saved.now;
    invalidateLoginShellEnvCache();
  }
}
const warm = async (shell: string): Promise<void> => { await prepare?.({ shell }); };

test('REV-010: recovering the login shell environment never blocks the event loop', async () => {
  const { shell } = fakeShell(() => `sleep 0.6\n${ENV_OUT}`);
  await withFakeShell(shell, async () => {
    let lastTick = Date.now();
    let maxGapMs = 0;
    const ticker = setInterval(() => {
      const now = Date.now();
      maxGapMs = Math.max(maxGapMs, now - lastTick);
      lastTick = now;
    }, 10);
    try {
      await warm(shell);
      assert.equal(readUserShellEnvVar('FOO_KEY'), 'bar');
      await new Promise((resolve) => setTimeout(resolve, 30));
    } finally {
      clearInterval(ticker);
    }
    assert.ok(maxGapMs < 250, `event loop stalled for ${maxGapMs}ms while probing the login shell`);
  });
});

test('REV-010: failed probes stay cached for 30s so missing keys never re-probe the shell', async () => {
  const { shell, dir } = fakeShell(() => 'exit 1');
  await withFakeShell(shell, async () => {
    const realNow = Date.now;
    let offset = 0;
    Date.now = () => realNow() + offset;
    await warm(shell);
    assert.equal(readUserShellEnvVar('MISSING_A'), undefined);
    offset += 5_000;
    await warm(shell);
    assert.equal(readUserShellEnvVar('MISSING_B'), undefined);
    assert.equal(callCount(dir), 1, 'a failed probe is reused for 30s instead of 2s');
    offset += 30_000;
    await warm(shell);
    readUserShellEnvVar('MISSING_C');
    assert.equal(callCount(dir), 2, 'expires 30s after completion');
  });
});

test('REV-010: invalidateLoginShellEnvCache forces a fresh probe', async () => {
  const { shell, dir } = fakeShell(() => ENV_OUT);
  await withFakeShell(shell, async () => {
    await warm(shell);
    assert.equal(readUserShellEnvVar('FOO_KEY'), 'bar');
    invalidateLoginShellEnvCache();
    await warm(shell);
    assert.equal(readUserShellEnvVar('FOO_KEY'), 'bar');
    assert.equal(callCount(dir), 2);
  });
});

test('REV-011: a minimal GUI PATH is augmented with the recovered login-shell PATH', async () => {
  const { shell } = fakeShell(() => ENV_OUT);
  await withFakeShell(shell, async () => {
    await warm(shell);
    process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
    const parts = (augmentedCliPath() ?? '').split(':');
    assert.ok(parts.includes('/nvm/bin'), `login-shell PATH dirs missing from ${parts.join(':')}`);
    for (const dir of ['/usr/bin', '/bin', '/usr/sbin', '/sbin']) assert.ok(parts.includes(dir), dir);
    assert.equal(new Set(parts).size, parts.length, 'no duplicate directories');
    const isolated = (augmentedCliPath({ HOME: '/nonexistent', PATH: '/only/this' }) ?? '').split(':');
    assert.ok(!isolated.includes('/nvm/bin'), 'an isolated sourceEnv never sees the login PATH');
    assert.ok(isolated.includes('/only/this'));
  });
});

test('REV-010: concurrent warmups share one probe and a hung probe is reaped with its children', async (t) => {
  if (!prepare) return t.skip('single-flight and tree cleanup are new behaviour');
  const { shell, dir } = fakeShell((d) => `sleep 60 &\necho $! > "${d}/child.pid"\nwait`);
  await withFakeShell(shell, async () => {
    const started = Date.now();
    await Promise.all([1, 2, 3].map(() => (shellEnv.prepareLoginShellEnvironment as never as (o: object) => Promise<void>)({ shell, timeoutMs: 1_500 })));
    assert.ok(Date.now() - started < 5_000);
    assert.equal(callCount(dir), 1);
    const pid = Number(readFileSync(join(dir, 'child.pid'), 'utf8').trim());
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  });
});

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const prepareWith = shellEnv.prepareLoginShellEnvironment as (o: object) => Promise<void>;
const readPid = async (dir: string): Promise<number> => {
  for (let i = 0; i < 100 && !existsSync(join(dir, 'child.pid')); i += 1) await sleep(50);
  return Number(readFileSync(join(dir, 'child.pid'), 'utf8').trim());
};
const HANG = (d: string): string => `sleep 60 &\necho $! > "${d}/child.pid"\nwait`;

test('REV-010: a timed-out probe gets SIGTERM first so the shell can clean up', async () => {
  const { shell, dir } = fakeShell((d) => `trap 'echo term > "${d}/got-term"; exit 0' TERM\n${HANG(d)}`);
  await withFakeShell(shell, async () => {
    await prepareWith({ shell, timeoutMs: 1_500 });
    await sleep(300);
    assert.ok(existsSync(join(dir, 'got-term')), 'probe was killed without a SIGTERM grace period');
  });
});

test('REV-010: a probe that ignores SIGTERM is SIGKILLed after a bounded grace, tree included', async () => {
  const { shell, dir } = fakeShell((d) => `trap '' TERM\n(trap '' TERM; sleep 60) &\necho $! > "${d}/child.pid"\nwhile :; do sleep 1; done`);
  await withFakeShell(shell, async () => {
    await prepareWith({ shell, timeoutMs: 1_500 });
    const pid = await readPid(dir);
    await sleep(1_200);
    assert.equal(alive(pid), false, 'TERM-ignoring descendant survived the bounded grace');
  });
});

test('REV-010: invalidate settles the pending warmup promptly and leaves no orphan group', async () => {
  const { shell, dir } = fakeShell((d) => `trap '' TERM\n(trap '' TERM; sleep 60) &\necho $! > "${d}/child.pid"\nwhile :; do sleep 1; done`);
  await withFakeShell(shell, async () => {
    const pending = prepareWith({ shell, timeoutMs: 10_000 });
    const pid = await readPid(dir);
    const started = Date.now();
    invalidateLoginShellEnvCache();
    await pending;
    assert.ok(Date.now() - started < 150, `warmup took ${Date.now() - started}ms to settle after invalidate`);
    await sleep(1_200);
    assert.equal(alive(pid), false, 'invalidated probe left an orphan process');
  });
});

test('REV-010: Host shutdown cancels an in-flight login-shell probe', async () => {
  const { shell, dir } = fakeShell(HANG);
  await withFakeShell(shell, async () => {
    const pending = prepareWith({ shell, timeoutMs: 10_000 });
    const pid = await readPid(dir);
    const host = new HarnessHost({
      hostVersion: 'test', adapters: [], transport: { send: () => undefined, log: () => undefined },
    });
    const started = Date.now();
    await host.shutdown();
    await pending;
    assert.ok(Date.now() - started < 2_000, `probe still pending ${Date.now() - started}ms after Host shutdown`);
    await sleep(1_200);
    assert.equal(alive(pid), false, 'probe outlived Host shutdown');
  });
});

test('REV-010: process exit never orphans a detached probe', async () => {
  const { shell, dir } = fakeShell(HANG);
  const script = `import('${new URL('../src/harness-host/transport/loginShellEnv.ts', import.meta.url).pathname}').then(`
    + `(m) => { m.prepareLoginShellEnvironment({ shell: ${JSON.stringify(shell)}, timeoutMs: 30000 });`
    + ` const fs = require('node:fs'); const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(join(dir, 'child.pid'))})) process.exit(0); }, 20); })`;
  const run = spawnSync(process.execPath, ['--import', 'tsx', '-e', script], { timeout: 20_000, cwd: process.cwd() });
  assert.equal(run.status, 0, String(run.stderr));
  const pid = Number(readFileSync(join(dir, 'child.pid'), 'utf8').trim());
  await sleep(300);
  assert.equal(alive(pid), false, 'detached probe survived parent exit');
});

test('REV-011: an explicit custom sourceEnv is isolated from the login shell even outside the test runner', async () => {
  const { shell } = fakeShell(() => ENV_OUT);
  await withFakeShell(shell, async () => {
    assert.equal(process.env.NODE_TEST_CONTEXT, undefined, 'precondition: no node test flag');
    await warm(shell);
    assert.equal(readUserShellEnvVar('FOO_KEY'), 'bar');
    assert.equal(readUserShellEnvVar('FOO_KEY', {}), undefined);
    assert.equal(readUserShellEnvVar('FOO_KEY', { FOO_KEY: 'custom' }), 'custom');
    assert.equal(readUserShellEnvVar('FOO_KEY', process.env), 'bar');
  });
});
