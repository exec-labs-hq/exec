import assert from 'node:assert/strict';
import test from 'node:test';

import type { ProcessResult } from '../src/reliability/processSupervisor.js';
import { CommandCodeAdapter } from '../src/harness-host/packs/command_code/index.js';
import type { BatchProcessRequest } from '../src/harness-host/transport/batch.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import { assertUnexpectedBindingExitSettlesTurn } from './support/turnTerminalConformance.js';

interface Recorded {
  readonly sessionId: string | null;
  readonly eventId: string;
  readonly event: HarnessEvent;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function result(overrides: Partial<ProcessResult> = {}): ProcessResult {
  return {
    terminalState: 'succeeded',
    exitCode: 0,
    signal: null,
    stdout: 'The patch is ready.',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: 15,
    ...overrides,
  };
}

function setup() {
  const events: Recorded[] = [];
  const requests: BatchProcessRequest[] = [];
  const run = deferred<ProcessResult>();
  const adapter = new CommandCodeAdapter({
    emit: (sessionId, payload) => events.push({ sessionId, ...payload }),
    detectFn: async () => ({ installed: true, version: '1.2.3' }),
    runBatch: async (request) => {
      requests.push(request);
      if (request.args[0] === 'mcp') {
        return result();
      }
      return run.promise;
    },
  });
  return { adapter, events, requests, run };
}

test('Command Code runs exact user text in explicit safe plan mode and maps the final response', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  await harness.adapter.send(ready.session, 'Review only the authentication tests.');

  const request = harness.requests[0];
  assert.ok(request);
  assert.equal(request.command, 'cmd');
  assert.deepEqual(request.args, [
    '--print', '--permission-mode', 'plan', '--max-turns', '10', '--skip-onboarding',
    'Review only the authentication tests.',
  ]);
  assert.equal(request.cwd, '/tmp/exec-worktree');
  assert.deepEqual(request.policy, {
    inactivityTimeoutMs: 120_000,
    hardTimeoutMs: 900_000,
    cancelGraceMs: 2_000,
    reapTimeoutMs: 2_000,
    outputLimitBytes: 262_144,
  });
  assert.equal(request.args.includes('--yolo'), false);
  assert.equal(request.args.includes('--auto-accept'), false);
  assert.equal(request.args.includes('--trust'), false);

  harness.run.resolve(result({ stdout: '\u001B[32mPlan complete\u001B[0m' }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.events.map((entry) => entry.event.kind), [
    'turn', 'phase_changed', 'message_delta', 'message_completed', 'turn', 'phase_changed',
  ]);
  assert.equal((harness.events[2]?.event as { text: string }).text, 'Plan complete');
});
test('Command Code prevents concurrent tasks and cancels its owned process on interrupt', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  await harness.adapter.send(ready.session, 'Inspect this patch.');
  await assert.rejects(harness.adapter.send(ready.session, 'Inspect another patch.'), /still working/);
  await harness.adapter.interrupt(ready.session);
  assert.equal(harness.requests[0]?.signal.aborted, true);
  harness.run.resolve(result({ terminalState: 'cancelled', exitCode: null, signal: 'SIGTERM' }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.events.map((entry) => entry.event.kind), [
    'turn', 'phase_changed', 'turn', 'phase_changed',
  ]);
  assert.equal((harness.events[2]?.event as { status: string }).status, 'cancelled');
});

test('Command Code marks an unexpected process runner loss as a terminal binding exit', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', bindingGeneration: 1,
  });
  await harness.adapter.send(ready.session, 'Inspect the patch.');
  harness.run.reject(new Error('the owned process exited unexpectedly'));
  await new Promise((resolve) => setImmediate(resolve));

  await assertUnexpectedBindingExitSettlesTurn(harness.events, 'command_code', 'stream_error');
});

test('Command Code reports bounded terminal failures without exposing child output', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  await harness.adapter.send(ready.session, 'Plan a refactor.');
  harness.run.resolve(result({
    terminalState: 'timed_out', exitCode: null, signal: 'SIGTERM', stderr: 'private native details', timedOutBy: 'hard',
  }));
  await new Promise((resolve) => setImmediate(resolve));
  const failure = harness.events.find((entry) => entry.event.kind === 'error')?.event as {
    failure: { code: string; message: string };
  };
  assert.deepEqual(failure.failure, {
    code: 'timeout', message: 'Command Code took too long to complete that task.', retryable: true,
  });
});

test('Command Code does not claim persistent sessions, models, commands, or native approvals', async () => {
  const harness = setup();
  const item = await harness.adapter.detect({});
  assert.equal(item.tier, 'B');
  assert.equal(item.capabilities.persistentSessions, false);
  assert.equal(item.capabilities.commandDiscovery, 'none');
  assert.equal(item.capabilities.approvals, 'run_scoped');
  assert.deepEqual(item.configuration.map((target) => target.id), ['executable_path']);
  await assert.rejects(
    harness.adapter.create({
      sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', modelId: 'any-model',
    }),
    /native configuration/,
  );
  await assert.rejects(
    harness.adapter.resume({
      sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', nativeSessionId: 'native-1',
    }),
    /cannot resume/,
  );
});

test('Command Code attaches project-scoped browser MCP, steers prompt, and cleans up on close when endpoint is live', async () => {
  const previousUrl = process.env.EXEC_BROWSER_MCP_URL;
  const previousToken = process.env.EXEC_BROWSER_MCP_TOKEN;
  process.env.EXEC_BROWSER_MCP_URL = 'http://127.0.0.1:8888/mcp';
  process.env.EXEC_BROWSER_MCP_TOKEN = 'cmd-secret-tok';
  try {
    const harness = setup();
    const ready = await harness.adapter.create({
      sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
    });
    // On create, mcp add was invoked
    assert.equal(harness.requests.length, 1);
    const addRequest = harness.requests[0];
    assert.ok(addRequest);
    assert.equal(addRequest.command, 'cmd');
    assert.deepEqual(addRequest.args, [
      'mcp', 'add', '-t', 'http', '-H', 'Authorization: Bearer cmd-secret-tok',
      '-s', 'project', 'exec-browser', 'http://127.0.0.1:8888/mcp',
    ]);
    assert.equal(addRequest.cwd, '/tmp/exec-worktree');

    // Now send a task
    await harness.adapter.send(ready.session, 'Review auth');
    assert.equal(harness.requests.length, 2);
    const taskRequest = harness.requests[1];
    assert.ok(taskRequest);
    assert.equal(taskRequest.command, 'cmd');
    assert.match(taskRequest.args[taskRequest.args.length - 1] ?? '', /## Exec built-in browser/);
    assert.match(taskRequest.args[taskRequest.args.length - 1] ?? '', /---\n\nReview auth/);
    assert.equal(taskRequest.env?.EXEC_BROWSER_MCP_URL, 'http://127.0.0.1:8888/mcp');
    assert.equal(taskRequest.env?.EXEC_BROWSER_MCP_TOKEN, 'cmd-secret-tok');
    harness.run.resolve(result({ stdout: 'Done' }));

    // Now close session
    await harness.adapter.close(ready.session);
    assert.equal(harness.requests.length, 3);
    const removeRequest = harness.requests[2];
    assert.ok(removeRequest);
    assert.deepEqual(removeRequest.args, [
      'mcp', 'remove', '-s', 'project', 'exec-browser',
    ]);
  } finally {
    if (previousUrl !== undefined) process.env.EXEC_BROWSER_MCP_URL = previousUrl;
    else delete process.env.EXEC_BROWSER_MCP_URL;
    if (previousToken !== undefined) process.env.EXEC_BROWSER_MCP_TOKEN = previousToken;
    else delete process.env.EXEC_BROWSER_MCP_TOKEN;
  }
});
