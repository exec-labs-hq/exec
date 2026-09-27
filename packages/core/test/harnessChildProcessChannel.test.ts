import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { ChildProcessChannel } from '../src/harness-host/transport/childProcessChannel.js';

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

  child.stdout.write('x'.repeat(1_048_577));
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

  child.stderr.write('x'.repeat(1_048_577));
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
