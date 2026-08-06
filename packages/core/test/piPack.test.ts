/** Pi pack tests replay a documented JSONL exchange rather than a hand-written API. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { AdapterError, type AdapterSession } from '../src/harness-host/adapter.js';
import { PiAdapter } from '../src/harness-host/packs/pi/index.js';
import type { PiDetection } from '../src/harness-host/packs/pi/settings.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import type { JsonRpcChannel } from '../src/harness-host/transport/jsonRpc.js';

const FIXTURE = readFileSync(join(import.meta.dirname, 'golden/pi/session.ndjson'), 'utf8')
  .trim()
  .split('\n');
const WORKTREE = '/tmp/exec-worktree';
const SESSION_FILE = '/home/example/.pi/agent/sessions/project/session-123.jsonl';

class ReplayChannel implements JsonRpcChannel {
  readonly sent: Array<Record<string, unknown>> = [];
  readonly logs: string[] = [];
  private lineHandler: ((line: string) => void) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;
  private commandReplies = new Map<string, Record<string, unknown>>();
  private nextCommands: Array<Record<string, unknown>> | null = null;

  constructor() {
    for (const line of FIXTURE.slice(0, 3)) {
      const frame = JSON.parse(line) as Record<string, unknown>;
      this.commandReplies.set(String(frame.command), frame.data as Record<string, unknown>);
    }
  }

  write(line: string): void {
    const request = JSON.parse(line) as Record<string, unknown>;
    this.sent.push(request);
    const type = request.type;
    if (typeof type !== 'string' || request.id === undefined) return;
    if (
      type === 'switch_session' ||
      type === 'set_model' ||
      type === 'abort' ||
      type === 'prompt'
    ) {
      this.respond(request, {});
      return;
    }
    if (type === 'get_commands' && this.nextCommands) {
      this.respond(request, { commands: this.nextCommands });
      this.nextCommands = null;
      return;
    }
    this.respond(request, this.commandReplies.get(type) ?? {});
  }
  onLine(handler: (line: string) => void): void {
    this.lineHandler = handler;
  }
  onExit(handler: (reason: string) => void): void {
    this.exitHandler = handler;
  }
  log(message: string): void {
    this.logs.push(message);
  }
  replay(line: string): void {
    this.lineHandler?.(line);
  }
  exit(reason = 'the agent process exited'): void {
    this.exitHandler?.(reason);
  }
  commandsOnNextRead(commands: Array<Record<string, unknown>>): void {
    this.nextCommands = commands;
  }
  stateOnNextRead(state: Record<string, unknown>): void {
    this.commandReplies.set('get_state', state);
  }
  requestsFor(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((request) => request.type === type);
  }

  private respond(request: Record<string, unknown>, data: Record<string, unknown>): void {
    this.lineHandler?.(
      JSON.stringify({
        type: 'response',
        id: request.id,
        command: request.type,
        success: true,
        data,
      }),
    );
  }
}

interface Recorded {
  sessionId: string | null;
  eventId: string;
  event: HarnessEvent;
}

function setup(detection?: Partial<PiDetection>) {
  const events: Recorded[] = [];
  let channel!: ReplayChannel;
  const adapter = new PiAdapter({
    emit: (sessionId, payload) => events.push({ sessionId, ...payload }),
    channelFactory: () => {
      channel = new ReplayChannel();
      return channel;
    },
    detectFn: async () => ({
      installed: true,
      version: '0.83.0',
      configPath: '/home/example/.pi/agent/settings.json',
      configPresent: true,
      ...detection,
    }),
  });
  return {
    adapter,
    events,
    get channel() {
      return channel;
    },
  };
}

async function open(harness: ReturnType<typeof setup>) {
  return harness.adapter.create({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
  });
}

test('Pi starts in strict RPC mode, captures its persistent session file, and discovers native controls', async () => {
  const harness = setup();
  const ready = await open(harness);

  assert.equal(ready.session.nativeSessionId, SESSION_FILE);
  assert.equal(ready.session.modelId, 'anthropic/claude-sonnet-4-6');
  assert.deepEqual(
    harness.channel.sent.map((request) => request.type),
    ['get_state', 'get_available_models', 'get_commands'],
  );
  assert.deepEqual(
    ready.models.map((model) => model.id),
    ['anthropic/claude-sonnet-4-6', 'openai/gpt-5.6'],
  );
  assert.deepEqual(
    ready.commands.map((command) => command.slash),
    ['/fix-tests', '/skill:brave-search'],
  );
  assert.equal(ready.capabilities.commandDiscovery, 'dynamic');
});

test('Pi does not record its unconfigured unknown model placeholder as provenance', async () => {
  let channel!: ReplayChannel;
  const adapter = new PiAdapter({
    emit: () => {},
    channelFactory: () => {
      channel = new ReplayChannel();
      channel.stateOnNextRead({
        model: { provider: 'unknown', id: 'unknown' },
        isStreaming: false,
        sessionFile: SESSION_FILE,
      });
      return channel;
    },
  });
  const ready = await adapter.create({
    sessionId: 'unknown-model',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
  });
  assert.equal(ready.session.modelId, null);
});

test('Pi restore uses the documented session switch command and never creates a replacement conversation', async () => {
  const harness = setup();
  const ready = await harness.adapter.resume({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    nativeSessionId: SESSION_FILE,
  });

  assert.equal(harness.channel.sent[0].type, 'switch_session');
  assert.equal(harness.channel.sent[0].sessionPath, SESSION_FILE);
  assert.equal(ready.session.nativeSessionId, SESSION_FILE);
});

test('user task text and selected Pi command reach prompt without rewriting', async () => {
  const harness = setup();
  const ready = await open(harness);
  const exact = '  Fix /auth\nwithout changing its public API. 😀  ';
  await harness.adapter.send(ready.session, exact);
  await harness.adapter.invokeCommand(ready.session, ready.commands[0], 'only unit tests');

  const prompts = harness.channel.requestsFor('prompt');
  assert.equal(prompts[0].message, exact);
  assert.equal(prompts[1].message, '/fix-tests only unit tests');
});

test('recorded Pi stream maps to message, activity, turn, and phase events', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;
  for (const line of FIXTURE.slice(3)) harness.channel.replay(line);

  assert.deepEqual(
    harness.events.map((entry) => entry.event.kind),
    [
      'phase_changed',
      'turn',
      'message_delta',
      'activity',
      'activity',
      'message_completed',
      'turn',
      'phase_changed',
    ],
  );
  assert.equal((harness.events[2].event as { text: string }).text, 'Done');
  assert.equal((harness.events[5].event as { text: string }).text, 'Done');
  assert.equal(new Set(harness.events.map((entry) => entry.eventId)).size, harness.events.length);
});

test('Pi reloads commands after a settled run and publishes only a real native change', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;
  harness.channel.commandsOnNextRead([
    { name: 'review', description: 'Review the patch', source: 'prompt' },
  ]);
  harness.channel.replay(JSON.stringify({ type: 'agent_settled' }));
  await new Promise((resolve) => setImmediate(resolve));

  const change = harness.events.find((entry) => entry.event.kind === 'commands_changed');
  assert.ok(change);
  assert.deepEqual(
    (change?.event as { commands: Array<{ slash: string }> }).commands.map(
      (command) => command.slash,
    ),
    ['/review'],
  );
});

test('unsupported extension dialogs are cancelled immediately instead of deadlocking Pi', async () => {
  const harness = setup();
  await open(harness);
  harness.channel.replay(
    JSON.stringify({
      type: 'extension_ui_request',
      id: 'ask-1',
      method: 'confirm',
      title: 'Proceed?',
    }),
  );

  const response = harness.channel.sent.find((request) => request.type === 'extension_ui_response');
  assert.deepEqual(response, { type: 'extension_ui_response', id: 'ask-1', cancelled: true });
});

test('Pi detects installation without inspecting credentials and rejects a stale session cleanly', async () => {
  const harness = setup({ installed: false, configPresent: false });
  const inventory = await harness.adapter.detect({});
  assert.equal(inventory.readiness, 'not_installed');

  const error = await harness.adapter
    .send({ sessionId: 'unknown' } as AdapterSession, 'hello')
    .then(
      () => assert.fail('must reject'),
      (reason: unknown) => reason as AdapterError,
    );
  assert.equal(error.code, 'unknown_session');
});
