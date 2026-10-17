import assert from 'node:assert/strict';
import test from 'node:test';

import type { ProcessResult } from '../src/reliability/processSupervisor.js';
import { AntigravityCliAdapter } from '../src/harness-host/packs/antigravity_cli/index.js';
import type { BatchProcessRequest } from '../src/harness-host/transport/batch.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import { assertUnexpectedBindingExitSettlesTurn } from './support/turnTerminalConformance.js';

interface Recorded {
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
    stdout: 'The requested review is complete.',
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
  const adapter = new AntigravityCliAdapter({
    emit: (_sessionId, payload) => events.push(payload),
    detectFn: async () => ({
      installed: true,
      version: '1.2.3',
      settingsPath: '/home/example/.gemini/antigravity-cli/settings.json',
      settingsPresent: true,
    }),
    runBatch: async (request) => {
      requests.push(request);
      return run.promise;
    },
  });
  return { adapter, events, requests, run };
}

test('Antigravity sends exact task text through documented one-shot mode without weakening permissions', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  await harness.adapter.send(ready.session, 'Review the login redirect behavior.');

  const request = harness.requests[0];
  assert.ok(request);
  assert.equal(request.command, 'agy');
  assert.deepEqual(request.args, [
    '-p', 'Review the login redirect behavior.',
  ]);
  assert.equal(request.cwd, '/tmp/exec-worktree');
  assert.equal(request.args.includes('--sandbox'), false);
  assert.equal(request.args.includes('--dangerously-skip-permissions'), false);
  assert.equal(request.args.includes('--always-approve'), false);

  harness.run.resolve(result({ stdout: '\u001B[32mReview complete\u001B[0m' }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.events.map((entry) => entry.event.kind), [
    'turn', 'phase_changed', 'message_delta', 'message_completed', 'turn', 'phase_changed',
  ]);
  assert.equal((harness.events[2]?.event as { text: string }).text, 'Review complete');
});
test('Antigravity owns one bounded task and safely cancels it', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  await harness.adapter.send(ready.session, 'Inspect the patch.');
  await assert.rejects(harness.adapter.send(ready.session, 'Inspect another patch.'), /still working/);
  await harness.adapter.interrupt(ready.session);
  assert.equal(harness.requests[0]?.signal.aborted, true);
  harness.run.resolve(result({ terminalState: 'cancelled', exitCode: null, signal: 'SIGTERM' }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((harness.events[2]?.event as { status: string }).status, 'cancelled');
});

test('Antigravity marks an unexpected process runner loss as a terminal binding exit', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', bindingGeneration: 1,
  });
  await harness.adapter.send(ready.session, 'Inspect the patch.');
  harness.run.reject(new Error('the owned process exited unexpectedly'));
  await new Promise((resolve) => setImmediate(resolve));

  await assertUnexpectedBindingExitSettlesTurn(harness.events, 'antigravity_cli', 'stream_error');
});

test('Antigravity does not invent resumes, models, commands, or structured approval controls', async () => {
  const harness = setup();
  const item = await harness.adapter.detect({});
  assert.equal(item.tier, 'B');
  assert.equal(item.capabilities.persistentSessions, false);
  assert.equal(item.capabilities.commandDiscovery, 'none');
  assert.equal(item.capabilities.approvals, 'run_scoped');
  assert.deepEqual(item.configuration.map((target) => target.id), ['executable_path', 'settings_file']);
  await assert.rejects(
    harness.adapter.create({
      bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', modelId: 'any-model',
    }),
    /native configuration/,
  );
  await assert.rejects(
    harness.adapter.resume({
      bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', nativeSessionId: 'native-1',
    }),
    /cannot resume/,
  );
});

test('Antigravity prepends browser steering instructions and gives the child the hub socket when the exec MCP server is attached', async () => {
  const previousCommand = process.env.EXEC_MCP_COMMAND;
  const previousSocket = process.env.EXEC_MCP_SOCKET;
  process.env.EXEC_MCP_COMMAND = '/Applications/Exec.app/Contents/MacOS/exec-mcp';
  process.env.EXEC_MCP_SOCKET = '/tmp/exec-test/mcp.sock';
  try {
    const harness = setup();
    const ready = await harness.adapter.create({
      bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
    });
    await harness.adapter.send(ready.session, 'Test browser task');
    const request = harness.requests[0];
    assert.ok(request);
    assert.equal(request.command, 'agy');
    assert.equal(request.args[0], '-p');
    assert.match(request.args[1] ?? '', /## Exec built-in browser/);
    assert.match(request.args[1] ?? '', /---\n\nTest browser task/);
    assert.equal(request.env?.EXEC_MCP_SOCKET, '/tmp/exec-test/mcp.sock');
    assert.equal(request.env?.EXEC_WORKSPACE_PATH, '/tmp/exec-worktree');
    assert.equal(request.env?.EXEC_MCP_WORKSPACE_PATH, '/tmp/exec-worktree');
    assert.equal(request.env?.EXEC_PROJECT_ID, undefined);
    harness.run.resolve(result({ stdout: 'Done' }));
  } finally {
    if (previousCommand !== undefined) process.env.EXEC_MCP_COMMAND = previousCommand;
    else delete process.env.EXEC_MCP_COMMAND;
    if (previousSocket !== undefined) process.env.EXEC_MCP_SOCKET = previousSocket;
    else delete process.env.EXEC_MCP_SOCKET;
  }
});

test('Antigravity catches MCP permission auto-denial and surfaces clear user guidance', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-denial', threadId: 'thread-denial', worktreePath: '/tmp/exec-worktree',
  });
  await harness.adapter.send(ready.session, 'Test memory search');
  harness.run.resolve(result({
    terminalState: 'failed',
    exitCode: 1,
    stdout: '',
    stderr: 'Permission denied: MCP tool call auto-denied pending mcp permission.',
  }));
  await new Promise((resolve) => setImmediate(resolve));
  const errEv = harness.events.find((e) => e.event.kind === 'error');
  assert.ok(errEv);
  assert.match(
    (errEv.event as { failure: { message: string } }).failure.message,
    /Antigravity auto-denied MCP tools.*Run 'agy' interactively/i,
  );
});
