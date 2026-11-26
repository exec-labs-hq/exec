import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { ChildProcessChannel } from '../src/harness-host/transport/childProcessChannel.js';
import { MAX_LF_RECORD_BYTES } from '../src/harness-host/transport/lfLineReader.js';

test('native stdout does not advance past a backpressured durable handler', async () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => boolean;
    pid: number;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  child.pid = 42;
  const channel = new ChildProcessChannel({
    command: 'fixture-agent',
    cwd: '/tmp',
    logTag: 'fixture',
    spawnFn: () => child as never,
  });
  const observed: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  channel.onLine(async (line) => {
    observed.push(line);
    if (line === 'first') await gate;
  });

  child.stdout.write('first\nsecond\n');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(observed, ['first']);

  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(observed, ['first', 'second']);
  child.emit('exit', 0, null);
});

test('a failed durable handler stops the native process before later output is observed', async () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: (signal?: NodeJS.Signals) => boolean;
    pid: number;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const signals: Array<NodeJS.Signals | undefined> = [];
  child.kill = (signal) => {
    signals.push(signal);
    return true;
  };
  child.pid = 43;
  const channel = new ChildProcessChannel({
    command: 'fixture-agent',
    cwd: '/tmp',
    logTag: 'fixture',
    spawnFn: () => child as never,
  });
  const observed: string[] = [];
  const exits: string[] = [];
  channel.onLine(async (line) => {
    observed.push(line);
    if (line === 'first') throw new Error('/private/response-body');
  });
  channel.onExit((reason) => exits.push(reason));

  child.stdout.write('first\nsecond\n');
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(observed, ['first']);
  assert.deepEqual(signals, ['SIGTERM']);
  assert.deepEqual(exits, ['Exec could not save the agent response']);
});

/**
 * Live incident: a Codex agent typed 1 MiB + 1 byte into a browser field. Codex
 * echoed those tool arguments in one `item/started` line, the old 1 MiB cap
 * killed Codex, and the user saw "Task could not finish". A legitimate large
 * protocol record must reach the handler and leave the process running.
 */
test('a large terminated native protocol record is delivered, not fatal', async () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: (signal?: NodeJS.Signals) => boolean;
    pid: number;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const signals: Array<NodeJS.Signals | undefined> = [];
  child.kill = (signal) => {
    signals.push(signal);
    return true;
  };
  child.pid = 47;
  const channel = new ChildProcessChannel({
    command: 'fixture-agent',
    cwd: '/tmp',
    logTag: 'fixture',
    spawnFn: () => child as never,
  });
  const sizes: number[] = [];
  channel.onLine((line) => {
    sizes.push(line.length);
  });
  const record = JSON.stringify({ method: 'item/started', params: { arguments: { text: ' '.repeat(1_048_577) } } });

  child.stdout.write(`${record}\n`);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(sizes, [record.length]);
  assert.deepEqual(signals, []);
  child.emit('exit', 0, null);
});

test('an unterminated native protocol record is bounded before it can retain arbitrary memory', async () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: (signal?: NodeJS.Signals) => boolean;
    pid: number;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const signals: Array<NodeJS.Signals | undefined> = [];
  child.kill = (signal) => {
    signals.push(signal);
    return true;
  };
  child.pid = 45;
  const channel = new ChildProcessChannel({
    command: 'fixture-agent',
    cwd: '/tmp',
    logTag: 'fixture',
    spawnFn: () => child as never,
  });
  const exits: string[] = [];
  channel.onExit((reason) => exits.push(reason));

  child.stdout.write('x'.repeat(MAX_LF_RECORD_BYTES + 1));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(signals, ['SIGTERM']);
  assert.deepEqual(exits, ['Exec could not save the agent response']);
});

test('an unterminated stderr diagnostic record is bounded and terminates the child', async () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: (signal?: NodeJS.Signals) => boolean;
    pid: number;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const signals: Array<NodeJS.Signals | undefined> = [];
  child.kill = (signal) => {
    signals.push(signal);
    return true;
  };
  child.pid = 46;
  const channel = new ChildProcessChannel({
    command: 'fixture-agent',
    cwd: '/tmp',
    logTag: 'fixture',
    spawnFn: () => child as never,
  });
  const exits: string[] = [];
  channel.onExit((reason) => exits.push(reason));

  child.stderr.write('x'.repeat(MAX_LF_RECORD_BYTES + 1));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(signals, ['SIGTERM']);
  assert.deepEqual(exits, ['Exec could not save the agent response']);
});

test('child stderr is redacted before it reaches the transient diagnostic sink', async () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => boolean;
    pid: number;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  child.pid = 44;
  const logs: string[] = [];
  new ChildProcessChannel({
    command: 'fixture-agent',
    cwd: '/Users/alice/private-worktree',
    logTag: 'fixture',
    log: (message) => logs.push(message),
    spawnFn: () => child as never,
  });

  child.stderr.write('Authorization: Bearer sk-secret-value /Users/alice/private-worktree/a.ts\n');
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(logs.length, 1);
  assert.equal(logs[0]!.includes('sk-secret-value'), false);
  assert.equal(logs[0]!.includes('/Users/alice/private-worktree'), false);
  child.emit('exit', 1, null);
});

test('JSON-RPC diagnostics keep only static text and a classification', async () => {
  const { JsonRpcClient } = await import('../src/harness-host/transport/jsonRpc.js');
  const logs: string[] = [];
  const sentinel = '/Users/alice/secret-project sk-sentinel';
  const channel = {
    write: () => { throw new Error(sentinel); },
    onLine: () => undefined,
    onExit: () => undefined,
    log: (message: string, fields?: unknown) => logs.push(JSON.stringify({ message, fields })),
  };
  const client = new JsonRpcClient({ channel });
  client.notify(`vendor/${sentinel}`);
  client.respond(sentinel, {});
  assert.equal(logs.length, 2);
  for (const entry of logs) assert.equal(entry.includes('sentinel') || entry.includes('alice'), false, entry);
});

test('the production channel sink persists only classified fields', async () => {
  const { mkdtempSync, readdirSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { channelLog } = await import('../src/harness-host/transport/childProcessChannel.js');
  const { closeProcessLogger, createProcessLogger } = await import('../src/logging/index.js');
  const dir = mkdtempSync(join(tmpdir(), 'exec-channel-log-'));
  try {
    createProcessLogger('channel-test', { EXEC_LOG_DIR: dir } as NodeJS.ProcessEnv);
    const sentinel = '/Users/alice/secret sk-sentinel';
    const error = Object.assign(new Error(sentinel), { name: sentinel, code: sentinel });
    const log = channelLog('fixture');
    log('codex failure', { code: 'spawn_failed', bytes: 3, error, extra: sentinel, signal: sentinel });
    log('codex failure', { code: 'sensitive_sentinel', signal: 'SIGSENTINEL' });
    await closeProcessLogger();
    const contents = readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8');
    assert.doesNotMatch(contents, /sentinel|alice/i);
    const records = contents.trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual([records[0].code, records[0].bytes, records[0].error_class], ['spawn_failed', 3, 'error']);
    assert.equal(records[1].code, undefined);
  } finally {
    await closeProcessLogger();
    rmSync(dir, { recursive: true, force: true });
  }
});
