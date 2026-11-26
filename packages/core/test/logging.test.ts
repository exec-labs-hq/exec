import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  closeProcessLogger,
  createLogger,
  createProcessLogger,
  defaultLogDirectory,
  fileSink,
  parseLogLevel,
  processLogger,
} from '../src/logging/index.js';

function capture(level?: 'debug' | 'info' | 'warn' | 'error') {
  const lines: string[] = [];
  const logger = createLogger({
    service: 'test',
    level,
    sink: { write: (line) => lines.push(line) },
    now: () => new Date('2026-11-26T10:00:00.000Z'),
  });
  return { logger, parsed: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

test('writes the shared core keys and merges child bindings', () => {
  const { logger, parsed } = capture();
  logger.child({ component: 'auth' }).warn('sign-in failed', { attempt: 2 });
  assert.deepEqual(parsed()[0], {
    attempt: 2, component: 'auth', time: '2026-11-26T10:00:00.000Z', level: 'WARN', service: 'test', msg: 'sign-in failed',
  });
});

test('drops lines below the configured level', () => {
  const { logger, parsed } = capture('warn');
  logger.info('quiet');
  logger.error('loud');
  assert.deepEqual(parsed().map((line) => line.msg), ['loud']);
});

test('redacts sensitive keys at any depth, defaults component to service, and never lets fields spoof core keys', () => {
  const { logger, parsed } = capture();
  logger.info('x', {
    headers: { Authorization: 'Bearer abc', 'x-api-key': 'k1' },
    sessionToken: 'tok',
    webhookSignature: 'sig-secret',
    route: '/a',
    service: 'evil',
    component: 'spoofed-root',
    level: 'DEBUG',
  });
  logger.child({ component: 'auth' }).warn('y', { component: 'spoofed-child' });
  const [rootLine, childLine] = parsed();
  assert.equal(JSON.stringify(rootLine).includes('abc'), false);
  assert.equal(JSON.stringify(rootLine).includes('k1'), false);
  assert.equal(JSON.stringify(rootLine).includes('tok'), false);
  assert.equal(JSON.stringify(rootLine).includes('sig-secret'), false);
  assert.equal(rootLine!.route, '/a');
  assert.equal(rootLine!.service, 'test');
  assert.equal(rootLine!.component, 'test');
  assert.equal(rootLine!.level, 'INFO');
  assert.equal(childLine!.component, 'auth');
});

test('serializes errors to name and code only, bounds strings, and survives circular input and throwing getters', () => {
  const { logger, parsed } = capture();
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  const fragile: Record<string, unknown> = { ok: 'yes', stack: 'fake-stack' };
  Object.defineProperty(fragile, 'explosive', {
    enumerable: true,
    get() {
      throw new Error('getter boom');
    },
  });
  const err = Object.assign(new Error('secret vendor message /Users/alice'), { code: 'E_VENDOR' });
  logger.error('boom', {
    error: err,
    reason: { name: 'PlainError', code: 42, message: 'leaked plain error message', stack: 'trace' },
    big: 'x'.repeat(10_000),
    circular,
    fragile,
  });
  const line = parsed()[0]!;
  const raw = JSON.stringify(line);
  assert.deepEqual(line.error, { name: 'Error', code: 'E_VENDOR' });
  assert.deepEqual(line.reason, { name: 'PlainError', code: '42' });
  assert.equal(raw.includes('secret vendor message'), false);
  assert.equal(raw.includes('/Users/alice'), false);
  assert.equal(raw.includes('leaked plain error message'), false);
  assert.equal(raw.includes('fake-stack'), false);
  assert.ok((line.big as string).endsWith('...[truncated]'));
  assert.deepEqual(line.circular, { self: '[circular]' });
  assert.deepEqual(line.fragile, { ok: 'yes', explosive: '[unreadable]' });
});

test('a throwing sink never reaches the caller', () => {
  const logger = createLogger({ service: 't', sink: { write: () => { throw new Error('disk'); } } });
  assert.doesNotThrow(() => logger.error('x'));
});

test('parseLogLevel is case-insensitive and unknown levels fall back to info', () => {
  assert.equal(parseLogLevel('loud'), 'info');
  assert.equal(parseLogLevel(undefined), 'info');
  assert.equal(parseLogLevel('debug'), 'debug');
  assert.equal(parseLogLevel('DEBUG'), 'debug');
  assert.equal(parseLogLevel(' Warn '), 'warn');
  assert.equal(parseLogLevel('ERROR'), 'error');
});

test('log directory honors the override then the platform default', () => {
  assert.equal(defaultLogDirectory({ EXEC_LOG_DIR: '/x' }, 'darwin', '/h'), '/x');
  assert.equal(defaultLogDirectory({}, 'darwin', '/Users/a'), '/Users/a/Library/Logs/Exec');
  assert.equal(defaultLogDirectory({}, 'linux', '/home/a'), '/home/a/.local/state/exec/logs');
  assert.equal(defaultLogDirectory({}, 'linux', ''), undefined);
});

test('file sink creates the directory, rolls by UTC day, and prunes old files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-log-'));
  const directory = join(root, 'nested');
  let day = '2026-11-26';
  const sink = fileSink(directory, 'svc', () => new Date(`${day}T10:00:00Z`));
  sink.write('one\n');
  day = '2026-11-27';
  sink.write('two\n');
  await sink.close();
  assert.deepEqual(readdirSync(directory).sort(), ['exec-svc.2026-11-26.log', 'exec-svc.2026-11-27.log']);
  assert.equal(readFileSync(join(directory, 'exec-svc.2026-11-27.log'), 'utf8'), 'two\n');
  assert.equal(statSync(directory).mode & 0o777, 0o700, 'log folder is owner-only');

  for (let i = 1; i <= 8; i += 1) writeFileSync(join(directory, `exec-svc.2026-10-0${i}.log`), '');
  writeFileSync(join(directory, 'exec-other.2026-10-01.log'), '');
  day = '2026-11-28';
  const next = fileSink(directory, 'svc', () => new Date(`${day}T10:00:00Z`));
  next.write('three\n');
  await next.close();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const names = readdirSync(directory);
  assert.ok(names.includes('exec-other.2026-10-01.log'), 'other services are untouched');
  assert.equal(names.filter((name) => name.startsWith('exec-svc.')).length, 7);
});

test('file sink enforces 0o600 on created and pre-existing files and recovers on the next UTC day after a stream error', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'exec-log-mode-'));
  const existing = join(directory, 'exec-svc.2026-11-26.log');
  writeFileSync(existing, '');
  chmodSync(existing, 0o644);
  mkdirSync(join(directory, 'exec-svc.2026-11-27.log'));

  let day = '2026-11-26';
  const sink = fileSink(directory, 'svc', () => new Date(`${day}T10:00:00Z`));
  sink.write('day1\n');
  assert.equal(statSync(existing).mode & 0o777, 0o600, 'pre-existing file tightened to 0o600');

  // Day 2 conflicts with a directory and triggers an async fs stream error.
  day = '2026-11-27';
  sink.write('day2\n');
  // Wait for libuv's async open to emit the EISDIR error on day 2's WriteStream.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  // Day 3 must recover and open the new day file with mode 0o600.
  day = '2026-11-28';
  sink.write('day3\n');
  await sink.close();
  const created = join(directory, 'exec-svc.2026-11-28.log');
  assert.equal(readFileSync(created, 'utf8'), 'day3\n');
  assert.equal(statSync(created).mode & 0o777, 0o600, 'newly created file has 0o600');
});

test('module-scope processLogger().child() resolves lazily after createProcessLogger', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'exec-proc-log-'));
  const earlyChild = processLogger().child({ component: 'early' });
  createProcessLogger('harness-host', { EXEC_LOG_DIR: directory, EXEC_LOG: 'DEBUG' });
  earlyChild.debug('lazy child works', { ok: true });
  await closeProcessLogger();
  const files = readdirSync(directory).filter((name) => name.startsWith('exec-harness-host.'));
  assert.equal(files.length, 1);
  const record = JSON.parse(readFileSync(join(directory, files[0]!), 'utf8').trim()) as Record<string, unknown>;
  assert.equal(record.service, 'harness-host');
  assert.equal(record.component, 'early');
  assert.equal(record.level, 'DEBUG');
  assert.equal(record.msg, 'lazy child works');
  assert.equal(record.ok, true);
});

test('file sink leaves the permissions of an existing log directory untouched', () => {
  const directory = mkdtempSync(join(tmpdir(), 'exec-log-shared-'));
  chmodSync(directory, 0o755);
  const sink = fileSink(directory, 'svc', () => new Date('2026-11-26T10:00:00Z'));
  sink.write('x\n');
  assert.equal(statSync(directory).mode & 0o777, 0o755);
});
