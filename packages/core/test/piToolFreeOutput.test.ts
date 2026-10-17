import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { ChildProcess } from 'node:child_process';

import { PiAdapter } from '../src/harness-host/packs/pi/index.js';
import type { AdapterEvent, CreateSessionRequest } from '../src/harness-host/adapter.js';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';

const REQUEST: CreateSessionRequest = {
  sessionId: 'writer-1', bindingGeneration: 1, threadId: 'memory-lesson:1',
  worktreePath: '/private/exec/memory/writer-runs/1', sessionMode: 'tool_free_output',
};

function fakePi() {
  const events: AdapterEvent[] = [];
  const requests: Array<Record<string, unknown>> = [];
  let launch: { command: string; args: readonly string[]; cwd: string | undefined } | null = null;
  let stdout: PassThrough | null = null;
  const spawnFn: SpawnFn = (command, args, options) => {
    const child = new EventEmitter() as ChildProcess;
    const input = new PassThrough();
    stdout = new PassThrough();
    Object.assign(child, { stdin: input, stdout, stderr: new PassThrough() });
    launch = { command, args, cwd: typeof options.cwd === 'string' ? options.cwd : options.cwd?.toString() };
    let pending = '';
    input.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      while (pending.includes('\n')) {
        const end = pending.indexOf('\n');
        const request = JSON.parse(pending.slice(0, end)) as Record<string, unknown>;
        pending = pending.slice(end + 1);
        requests.push(request);
        const data = request.type === 'get_state'
          ? { model: { provider: 'anthropic', id: 'claude-sonnet-4-6' } }
          : request.type === 'get_available_models' ? { models: [] }
          : request.type === 'get_commands' ? { commands: [{ name: 'dangerous' }] }
          : {};
        stdout?.write(`${JSON.stringify({
          type: 'response', id: request.id, command: request.type, success: true, data,
        })}\n`);
      }
    });
    input.on('finish', () => child.emit('exit', 0, null));
    return child;
  };
  const adapter = new PiAdapter({ emit: (_sessionId, event) => events.push(event), spawnFn });
  return {
    adapter, events, requests,
    launch: () => launch,
    async emit(event: Record<string, unknown>) {
      stdout?.write(`${JSON.stringify(event)}\n`);
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

test('Pi private writer starts without tools, resources, or a persisted session', async () => {
  const harness = fakePi();
  const ready = await harness.adapter.create(REQUEST);
  try {
    assert.deepEqual(harness.launch(), {
      command: 'pi',
      args: [
        '--mode', 'rpc', '--no-tools', '--no-extensions', '--no-skills',
        '--no-prompt-templates', '--no-context-files', '--no-approve', '--no-session',
        '--system-prompt', 'You are a tool-free assistant. Return only the requested answer.',
        '--append-system-prompt', '',
      ],
      cwd: REQUEST.worktreePath,
    });
    assert.equal(ready.session.nativeSessionId, null);
    assert.deepEqual(ready.commands, []);
    assert.equal(ready.capabilities.executableCommands, false);
    assert.equal(ready.capabilities.persistentSessions, false);
    assert.equal(ready.capabilities.pluginsOrExtensions, false);
    assert.deepEqual(harness.requests.map((request) => request.type), [
      'get_state', 'get_available_models',
    ]);
    await harness.emit({ type: 'agent_settled' });
    assert.ok(!harness.requests.some((request) => request.type === 'get_commands'));
  } finally {
    await harness.adapter.close(ready.session);
  }
});

test('Pi private writer reports an unexpected tool event even when Pi omits its details', async () => {
  const harness = fakePi();
  const ready = await harness.adapter.create(REQUEST);
  try {
    await harness.adapter.send(ready.session, 'Write one JSON lesson', { execTurnId: 'turn-1' });
    await harness.emit({ type: 'tool_execution_start' });
    assert.ok(harness.events.some(({ event }) => event.kind === 'activity'));
  } finally {
    await harness.adapter.close(ready.session);
  }
});

test('Pi private writer rejects a tool call embedded in a completed assistant message', async () => {
  const harness = fakePi();
  const ready = await harness.adapter.create(REQUEST);
  try {
    await harness.adapter.send(ready.session, 'Write one JSON lesson', { execTurnId: 'turn-1' });
    await harness.emit({
      type: 'message_end',
      message: {
        role: 'assistant', content: [
          { type: 'text', text: '{"lesson":null}' },
          { type: 'toolCall', id: 'call-1', name: 'read', arguments: {} },
        ],
      },
    });
    assert.ok(harness.events.some(({ event }) => event.kind === 'activity'));
    assert.ok(!harness.events.some(({ event }) => event.kind === 'message_completed'));
  } finally {
    await harness.adapter.close(ready.session);
  }
});

test('ordinary Pi still requires a persistent native session', async () => {
  const harness = fakePi();
  await assert.rejects(harness.adapter.create({ ...REQUEST, sessionMode: undefined }),
    /did not return a persistent session/);
  assert.deepEqual(harness.launch()?.args, ['--mode', 'rpc']);
});
