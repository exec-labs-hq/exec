import assert from 'node:assert/strict';
import test from 'node:test';

import type { AdapterEvent } from '../src/harness-host/adapter.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import { openCodeMessageId } from '../src/harness-host/packs/opencode/transcript.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import type { HarnessRuntimeEventDraft } from '../src/harness-host/runtimeEvent.js';
import { assertTaskLifecycleContract } from './integration/taskLifecycleContract.js';
import { assertUnexpectedBindingExitSettlesTurn } from './support/turnTerminalConformance.js';
import type {
  OpenCodeCommandRequest,
  OpenCodeConnection,
  OpenCodePermissionResponse,
  OpenCodePrompt,
} from '../src/harness-host/transport/opencode.js';

interface Recorded {
  readonly sessionId: string | null;
  readonly eventId: string;
  readonly execTurnId?: string;
  readonly runtime?: HarnessRuntimeEventDraft;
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

function setup(v2 = false) {
  const events: Recorded[] = [];
  const prompts: Array<{ sessionId: string; body: OpenCodePrompt }> = [];
  const commands: Array<{ sessionId: string; body: OpenCodeCommandRequest }> = [];
  const aborts: string[] = [];
  const permissions: Array<{ sessionId: string; permissionId: string; response: OpenCodePermissionResponse }> = [];
  const streamDone = deferred<void>();
  let emitEvent!: (event: unknown) => void | Promise<void>;
  let messages: Array<{ info: unknown; parts: readonly unknown[] }> = [];
  let onClosed!: () => void;
  const connection: OpenCodeConnection = {
    health: async () => ({ healthy: true, version: '1.2.3' }),
    createSession: async () => ({ id: 'opencode-native-1' }),
    getSession: async (id) => ({ id }),
    listMessages: async () => messages,
    listCommands: async () => [{ name: 'review', description: 'Review the patch' }],
    listModels: async () => ({
      providers: [{
        id: 'anthropic', name: 'Anthropic', models: { 'claude-sonnet': { name: 'Claude Sonnet' } },
      }],
      defaultModels: {},
    }),
    prompt: async (sessionId, body) => { prompts.push({ sessionId, body }); },
    command: async (sessionId, body) => { commands.push({ sessionId, body }); },
    abort: async (sessionId) => { aborts.push(sessionId); },
    respondPermission: async (sessionId, permissionId, response) => { permissions.push({ sessionId, permissionId, response }); },
    events: async (_signal, callback) => {
      emitEvent = callback;
      await streamDone.promise;
    },
    close: async () => { streamDone.resolve(); },
  };
  const adapter = new OpenCodeAdapter({
    emit: (sessionId, payload) => events.push({ sessionId, ...payload }),
    ...(v2 ? {
      emitV2: {
        emitDurable: async (sessionId: string, payload: AdapterEvent) => {
          events.push({ sessionId, ...payload });
        },
        emitCoalesced: (sessionId: string | null, payload: AdapterEvent) => {
          events.push({ sessionId, ...payload });
        },
        tryEmitTransient: (sessionId: string | null, payload: AdapterEvent) => {
          events.push({ sessionId, ...payload });
          return true;
        },
      },
    } : {}),
    detectFn: async () => ({
      installed: true, version: '1.2.3', configPath: '/home/example/.config/opencode/opencode.json', configPresent: true,
    }),
    connectionFactory: async (_request, closed) => {
      onClosed = closed;
      return connection;
    },
  });
  return {
    adapter, events, prompts, commands, aborts, permissions,
    emitEvent: () => emitEvent,
    setMessages: (value: typeof messages) => { messages = value; },
    onClosed: () => onClosed,
    failStream: (error: unknown) => streamDone.reject(error),
  };
}

test('OpenCode maps its server session, native model, commands, streamed text, tool activity, and approvals', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', modelId: 'anthropic/claude-sonnet',
  });
  harness.adapter.bound(ready.session);

  assert.equal(ready.session.nativeSessionId, 'opencode-native-1');
  assert.deepEqual(ready.models.map((model) => model.id), ['anthropic/claude-sonnet']);
  assert.deepEqual(ready.commands.map((command) => command.slash), ['/review']);

  await harness.adapter.send(ready.session, 'inspect this patch');
  assert.deepEqual(harness.prompts, [{
    sessionId: 'opencode-native-1',
    body: {
      parts: [{ type: 'text', text: 'inspect this patch' }],
      model: { providerID: 'anthropic', modelID: 'claude-sonnet' },
    },
  }]);

  harness.emitEvent()({ type: 'message.updated', properties: { info: { id: 'assistant-1', role: 'assistant' } } });
  harness.emitEvent()({
    type: 'message.part.updated',
    properties: { part: { id: 'part-1', sessionID: 'opencode-native-1', messageID: 'assistant-1', type: 'text' }, delta: 'Done' },
  });
  harness.emitEvent()({
    type: 'message.part.updated',
    properties: {
      part: { id: 'tool-1', sessionID: 'opencode-native-1', type: 'tool', tool: 'edit', state: { status: 'completed', title: 'Update README' } },
    },
  });
  harness.emitEvent()({
    type: 'permission.updated',
    properties: { id: 'permission-1', sessionID: 'opencode-native-1', title: 'Run tests' },
  });
  await harness.adapter.respond(ready.session, 'permission-1', { decision: 'always', allow: true });
  assert.deepEqual(harness.permissions, [{
    sessionId: 'opencode-native-1', permissionId: 'permission-1', response: { response: 'always' },
  }]);
  harness.emitEvent()({ type: 'session.idle', properties: { sessionID: 'opencode-native-1' } });

  assert.deepEqual(
    harness.events.map((entry) => entry.event.kind),
    ['turn', 'phase_changed', 'message_delta', 'activity', 'approval_request', 'phase_changed', 'message_completed', 'turn', 'phase_changed'],
  );
  assert.equal((harness.events[6]?.event as { text: string }).text, 'Done');
});
test('OpenCode V2 commits its bounded REST snapshot before completing the exact Exec turn', async () => {
  const harness = setup(true);
  const execTurnId = 'exec-turn-1';
  const userMessageId = openCodeMessageId(execTurnId);
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
    transcriptProtocol: 'v2',
  });
  harness.adapter.bound(ready.session);
  await harness.adapter.send(ready.session, 'inspect this patch', { execTurnId });
  assert.equal(harness.prompts[0]?.body.messageID, userMessageId);

  const info = {
    id: 'assistant-1', role: 'assistant', parentID: userMessageId,
  };
  const textPart = {
    id: 'part-1',
    sessionID: 'opencode-native-1',
    messageID: 'assistant-1',
    type: 'text',
    text: 'Done',
  };
  const toolPart = {
    id: 'part-2',
    sessionID: 'opencode-native-1',
    messageID: 'assistant-1',
    type: 'tool',
    callID: 'call-1',
    tool: 'edit',
    state: { status: 'completed', title: 'Update README', input: { path: 'README.md' }, output: 'updated' },
  };
  await harness.emitEvent()({ type: 'message.updated', properties: { info } });
  await harness.emitEvent()({
    type: 'message.part.updated', properties: { part: textPart, delta: 'Done' },
  });
  harness.setMessages([{ info, parts: [textPart, toolPart] }]);
  await harness.emitEvent()({ type: 'session.idle', properties: { sessionID: 'opencode-native-1' } });

  const durable = harness.events.filter((entry) => entry.event.kind !== 'phase_changed');
  assertTaskLifecycleContract(durable, { execTurnId, terminalStatus: 'completed' });
  assert.deepEqual(durable.map((entry) => entry.event.kind), [
    'turn', 'item_upsert', 'message_delta', 'item_upsert', 'item_upsert', 'turn',
  ]);
  assert.ok(durable.every((entry) => entry.execTurnId === execTurnId));
  const finalText = durable[3]?.event;
  assert.equal(finalText?.kind, 'item_upsert');
  if (finalText?.kind === 'item_upsert') {
    assert.equal(finalText.blocks[0]?.storage.kind, 'inline_text');
    if (finalText.blocks[0]?.storage.kind === 'inline_text') {
      assert.equal(finalText.blocks[0].storage.text, 'Done');
    }
  }
  assert.equal(durable.at(-1)?.event.kind, 'turn');
});

test('OpenCode forwards exact native commands, rejects concurrent turns, and interrupts the vendor session', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({ sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
  harness.adapter.bound(ready.session);
  await harness.adapter.invokeCommand(ready.session, {
    id: 'opencode:review', slash: '/review', title: '/review', executable: true,
  }, 'only tests');
  assert.deepEqual(harness.commands, [{
    sessionId: 'opencode-native-1', body: { command: 'review', arguments: 'only tests' },
  }]);
  await assert.rejects(harness.adapter.send(ready.session, 'another task'), /still working/);
  await harness.adapter.interrupt(ready.session);
  assert.deepEqual(harness.aborts, ['opencode-native-1']);
});

test('OpenCode buffers startup events until Harness Host has bound the session', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({ sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
  harness.emitEvent()({ type: 'session.status', properties: { sessionID: 'opencode-native-1', status: { type: 'busy' } } });
  assert.deepEqual(harness.events, []);
  harness.adapter.bound(ready.session);
  assert.equal(harness.events[0]?.event.kind, 'phase_changed');
});

test('OpenCode keeps a routine unmapped stream event out of the transcript', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
  });
  harness.adapter.bound(ready.session);

  await harness.emitEvent()({
    type: 'session.compacted',
    properties: {
      sessionID: 'opencode-native-1',
      content: 'private vendor payload',
      authorization: 'Bearer must-not-reach-the-transcript',
    },
  });

  assert.equal(harness.events.length, 0, 'a routine unmapped notification must not surface a transcript fault');
  assert.doesNotMatch(JSON.stringify(harness.events), /private vendor|must-not-reach/);
});

test('OpenCode flushes a terminal startup failure that arrives before host binding', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({ sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
  harness.onClosed()();
  assert.deepEqual(harness.events, []);
  harness.adapter.bound(ready.session);
  assert.deepEqual(harness.events.map((entry) => entry.event.kind), ['error', 'phase_changed']);
});

test('OpenCode fails the conversation closed when its event stream stops', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({ sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
  harness.adapter.bound(ready.session);
  harness.failStream(new Error('stream disconnected'));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(harness.events.map((entry) => entry.event.kind), ['error', 'phase_changed']);
  await assert.rejects(harness.adapter.send(ready.session, 'another task'), /no longer connected/);
});

test('OpenCode marks an unexpected server close as a terminal binding exit', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', bindingGeneration: 1,
  });
  harness.adapter.bound?.(ready.session);

  harness.onClosed()();
  await new Promise((resolve) => setImmediate(resolve));

  await assertUnexpectedBindingExitSettlesTurn(harness.events, 'opencode', 'process_exit');
});

test('OpenCode does not bind a conversation after the local server exits during startup', async () => {
  let close!: () => void;
  const adapter = new OpenCodeAdapter({
    emit: () => {},
    connectionFactory: async (_request, onClosed) => {
      close = onClosed;
      return {
        health: async () => ({ healthy: true }),
        createSession: async () => {
          close();
          return { id: 'opencode-native-1' };
        },
        getSession: async (id) => ({ id }),
        listCommands: async () => [],
        listModels: async () => ({ providers: [], defaultModels: {} }),
        listMessages: async () => [],
        prompt: async () => {}, command: async () => {}, abort: async () => {}, respondPermission: async () => {},
        events: async () => {}, close: async () => {},
      };
    },
  });
  await assert.rejects(
    adapter.create({ sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' }),
    /stopped while the conversation was starting/,
  );
});

test('OpenCode detection does not inspect credentials and exposes only safe settings targets', async () => {
  const harness = setup();
  const item = await harness.adapter.detect({});
  assert.equal(item.readiness, 'ready');
  assert.deepEqual(item.configuration.map((target) => target.id), ['executable_path', 'config_file']);
  assert.equal(item.capabilities.modelSelection, 'new_session');
});

test('OpenCode steers browser tool on first prompt only when the exec MCP server is attached', async () => {
  const previousCommand = process.env.EXEC_MCP_COMMAND;
  const previousSocket = process.env.EXEC_MCP_SOCKET;
  try {
    process.env.EXEC_MCP_COMMAND = '/Applications/Exec.app/Contents/MacOS/exec-mcp';
    process.env.EXEC_MCP_SOCKET = '/tmp/exec-test/mcp.sock';
    const harness = setup();
    const ready = await harness.adapter.create({
      sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
    });
    harness.adapter.bound?.(ready.session);

    await harness.adapter.send(ready.session, 'First prompt');
    assert.equal(harness.prompts.length, 1);
    const firstText = (harness.prompts[0]?.body.parts[0] as { text: string }).text;
    assert.match(firstText, /Exec built-in browser/);
    assert.match(firstText, /First prompt$/);

    // Complete the first turn so a second turn can start
    harness.emitEvent()({ type: 'session.idle', properties: { sessionID: 'opencode-native-1' } });

    // Second prompt must not include preamble
    await harness.adapter.send(ready.session, 'Second prompt');
    assert.equal(harness.prompts.length, 2);
    const secondText = (harness.prompts[1]?.body.parts[0] as { text: string }).text;
    assert.equal(secondText, 'Second prompt');
    assert.doesNotMatch(secondText, /Exec built-in browser/);

    await harness.adapter.close(ready.session);
  } finally {
    if (previousCommand !== undefined) process.env.EXEC_MCP_COMMAND = previousCommand;
    else delete process.env.EXEC_MCP_COMMAND;
    if (previousSocket !== undefined) process.env.EXEC_MCP_SOCKET = previousSocket;
    else delete process.env.EXEC_MCP_SOCKET;
  }
});
