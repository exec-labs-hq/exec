import assert from 'node:assert/strict';
import test from 'node:test';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';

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
  const deleted: string[] = [];
  const permissions: Array<{ sessionId: string; permissionId: string; response: OpenCodePermissionResponse }> = [];
  const streamDone = deferred<void>();
  let emitEvent!: (event: unknown) => void | Promise<void>;
  let messages: Array<{ info: unknown; parts: readonly unknown[] }> = [];
  let onClosed!: () => void;
  const connection: OpenCodeConnection = {
    health: async () => ({ healthy: true, version: '1.2.3' }),
    attachMcp: async () => {},
    createSession: async () => ({ id: 'opencode-native-1' }),
    getSession: async (id) => ({ id }),
    deleteSession: async (id) => { deleted.push(id); },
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
    adapter, events, prompts, commands, aborts, permissions, deleted,
    emitEvent: () => emitEvent,
    setMessages: (value: typeof messages) => { messages = value; },
    onClosed: () => onClosed,
    failStream: (error: unknown) => streamDone.reject(error),
  };
}

test('OpenCode maps its server session, native model, commands, streamed text, tool activity, and approvals', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', modelId: 'anthropic/claude-sonnet',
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
test('OpenCode 1.18 permission.asked reaches the person as an approval request', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
  });
  harness.adapter.bound?.(ready.session);
  await harness.adapter.send(ready.session, 'read the attachment');

  // Shape captured from a real `opencode serve` 1.18.34: no `title`, only the ask.
  harness.emitEvent()({
    type: 'permission.asked',
    properties: {
      id: 'per_1',
      sessionID: 'opencode-native-1',
      permission: 'external_directory',
      patterns: ['/tmp/outside/*'],
      metadata: { filepath: '/tmp/outside/note.txt' },
    },
  });
  await new Promise((resolve) => setImmediate(resolve));

  const approval = harness.events.map((entry) => entry.event).find((event) => event.kind === 'approval_request');
  assert.ok(approval, 'the approval must be surfaced instead of hanging the turn');
  assert.equal((approval as { nativeRequestId: string }).nativeRequestId, 'per_1');
  assert.match((approval as { title: string }).title, /external_directory.*\/tmp\/outside/);
  assert.equal(harness.events.at(-1)?.event.kind, 'phase_changed');
});
test('stopping a task is not reported as an OpenCode failure, and the next task can start', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
  });
  harness.adapter.bound?.(ready.session);
  await harness.adapter.send(ready.session, 'long task');
  const before = harness.events.length;

  await harness.adapter.interrupt(ready.session);
  // What a real `opencode serve` sends once it has honoured our abort.
  harness.emitEvent()({
    type: 'session.error',
    properties: { sessionID: 'opencode-native-1', error: { name: 'MessageAbortedError', data: { message: 'Aborted' } } },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(harness.aborts, ['opencode-native-1']);
  assert.deepEqual(
    harness.events.slice(before).map((entry) => entry.event.kind),
    [],
    'the Host settles an interrupted turn itself; a second terminal from the adapter is refused and kills the server',
  );
  await harness.adapter.send(ready.session, 'next task');
});

test('an OpenCode abort nobody here asked for is still a failure', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree',
  });
  harness.adapter.bound?.(ready.session);
  await harness.adapter.send(ready.session, 'long task');
  const before = harness.events.length;

  harness.emitEvent()({
    type: 'session.error',
    properties: { sessionID: 'opencode-native-1', error: { name: 'MessageAbortedError', data: { message: 'Aborted' } } },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(harness.events.slice(before).some((entry) => entry.event.kind === 'error'));
});

test('OpenCode V2 commits its bounded REST snapshot before completing the exact Exec turn', async () => {
  const harness = setup(true);
  const execTurnId = 'exec-turn-1';
  const userMessageId = openCodeMessageId(execTurnId);
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1',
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
  const ready = await harness.adapter.create({ bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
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
  const ready = await harness.adapter.create({ bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
  harness.emitEvent()({ type: 'session.status', properties: { sessionID: 'opencode-native-1', status: { type: 'busy' } } });
  assert.equal(harness.events.length, 0);
  harness.adapter.bound(ready.session);
  assert.equal(harness.events[0]?.event.kind, 'phase_changed');
});

test('OpenCode keeps a routine unmapped stream event out of the transcript', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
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
  const ready = await harness.adapter.create({ bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
  harness.onClosed()();
  assert.equal(harness.events.length, 0);
  harness.adapter.bound(ready.session);
  assert.deepEqual(harness.events.map((entry) => entry.event.kind), ['error', 'phase_changed']);
});

test('OpenCode fails the conversation closed when its event stream stops', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({ bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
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
        deleteSession: async () => {},
        listCommands: async () => [],
        listModels: async () => ({ providers: [], defaultModels: {} }),
        listMessages: async () => [],
        prompt: async () => {}, command: async () => {}, abort: async () => {}, respondPermission: async () => {},
        events: async () => {}, close: async () => {},
      };
    },
  });
  await assert.rejects(
    adapter.create({ bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' }),
    /stopped while the conversation was starting/,
  );
});

test('OpenCode detection does not inspect credentials and exposes only safe settings targets', async () => {
  const harness = setup();
  const item = await harness.adapter.detect({});
  assert.equal(item.readiness, 'ready');
  assert.deepEqual(item.configuration.map((target) => target.id), ['executable_path', 'sign_in', 'config_file']);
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
      bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree',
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

test('OpenCode private writer keeps the whole text of a part that arrives without a delta', async () => {
  // OpenCode 1.18 streams text as `message.part.delta` and then sends the
  // finished part with its whole text and no delta. A writer's only output is
  // that text, so dropping it left every lesson run with "no output".
  const harness = setup();
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'writer-1', threadId: 'memory-lesson:1', worktreePath: '/tmp/exec-writer',
    sessionMode: 'tool_free_output',
  });
  harness.adapter.bound(ready.session);
  await harness.adapter.send(ready.session, 'return the JSON');

  harness.emitEvent()({ type: 'message.updated', properties: { info: { id: 'assistant-1', role: 'assistant' } } });
  harness.emitEvent()({
    type: 'message.part.updated',
    properties: {
      part: { id: 'part-1', sessionID: 'opencode-native-1', messageID: 'assistant-1', type: 'text', text: '{"ok":true}' },
    },
  });
  harness.emitEvent()({ type: 'session.idle', properties: { sessionID: 'opencode-native-1' } });
  await new Promise((resolve) => setImmediate(resolve));

  const completed = harness.events.filter((entry) => entry.event.kind === 'message_completed');
  assert.deepEqual(completed.map((entry) => (entry.event as { text: string }).text), ['{"ok":true}']);
});

test('OpenCode deletes a private writer conversation when it closes, and leaves a normal one alone', async () => {
  const writer = setup();
  const writing = await writer.adapter.create({
    bindingGeneration: 1, sessionId: 'writer-1', threadId: 'memory-lesson:1', worktreePath: '/tmp/exec-writer',
    sessionMode: 'tool_free_output',
  });
  await writer.adapter.close(writing.session);
  assert.deepEqual(writer.deleted, ['opencode-native-1']);

  const chat = setup();
  const chatting = await chat.adapter.create({ bindingGeneration: 1, sessionId: 'chat-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
  await chat.adapter.close(chatting.session);
  assert.deepEqual(chat.deleted, []);
});

test('OpenCode private writer launches with no Exec tools even when the daemon offers them', async () => {
  // An explicit `undefined` used to fall back to the environment default and
  // quietly re-attached the tools.
  const previous = { command: process.env.EXEC_MCP_COMMAND, socket: process.env.EXEC_MCP_SOCKET };
  process.env.EXEC_MCP_COMMAND = '/Applications/Exec.app/Contents/MacOS/exec-mcp';
  process.env.EXEC_MCP_SOCKET = '/tmp/exec-test/mcp.sock';
  try {
    const launches: Array<{ command: string; env: Record<string, string | undefined> }> = [];
    const spawnFn = ((command: string, _args: string[], options: { env: Record<string, string | undefined> }) => {
      launches.push({ command, env: options.env });
      throw new Error('stop after recording the launch');
    }) as unknown as SpawnFn;
    const launch = async (sessionMode?: 'tool_free_output') => {
      const adapter = new OpenCodeAdapter({ emit: () => undefined, spawnFn });
      await adapter.create({
        bindingGeneration: 1, sessionId: 's', threadId: 't', worktreePath: '/tmp/exec-writer', ...(sessionMode ? { sessionMode } : {}),
      }).catch(() => undefined);
      return launches.at(-1)!.env;
    };
    const writerEnv = await launch('tool_free_output');
    assert.equal(writerEnv.EXEC_MCP_SOCKET, undefined);
    assert.equal(writerEnv.OPENCODE_CONFIG_CONTENT, undefined);
    // A chat's Exec server is attached to its own child, so OpenCode's environment, which
    // every MCP child inherits, carries no Exec value.
    const chatEnv = await launch();
    assert.equal(chatEnv.EXEC_MCP_SOCKET, undefined);
    assert.equal(chatEnv.EXEC_MCP_TOKEN, undefined);
    assert.equal(chatEnv.OPENCODE_CONFIG_CONTENT, undefined);
  } finally {
    if (previous.command === undefined) delete process.env.EXEC_MCP_COMMAND; else process.env.EXEC_MCP_COMMAND = previous.command;
    if (previous.socket === undefined) delete process.env.EXEC_MCP_SOCKET; else process.env.EXEC_MCP_SOCKET = previous.socket;
  }
});

test('OpenCode names an MCP tool call by its tool when the vendor reports an empty title', async () => {
  const harness = setup();
  const ready = await harness.adapter.create({ bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree' });
  harness.adapter.bound(ready.session);
  await harness.adapter.send(ready.session, 'check memory');
  // OpenCode gives MCP tools `state.title === ""`. `"" ?? tool` kept the empty
  // string, so the row had no name and its query looked like the tool.
  for (const title of ['', '   ', undefined]) {
    harness.emitEvent()({
      type: 'message.part.updated',
      properties: {
        part: {
          id: `tool-${String(title)}`, sessionID: 'opencode-native-1', type: 'tool', tool: 'exec_memory_retrieve',
          state: { status: 'completed', ...(title === undefined ? {} : { title }) },
        },
      },
    });
  }
  const labels = harness.events.flatMap((entry) => entry.event.kind === 'activity' ? [entry.event.label] : []);
  assert.deepEqual(labels, ['exec_memory_retrieve', 'exec_memory_retrieve', 'exec_memory_retrieve']);
});

test('OpenCode V2 titles an MCP tool item by its tool when the vendor title is empty', async () => {
  const harness = setup(true);
  const execTurnId = 'exec-turn-1';
  const userMessageId = openCodeMessageId(execTurnId);
  const ready = await harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', transcriptProtocol: 'v2',
  });
  harness.adapter.bound(ready.session);
  await harness.adapter.send(ready.session, 'check memory', { execTurnId });
  const info = { id: 'assistant-1', role: 'assistant', parentID: userMessageId };
  const toolPart = {
    id: 'part-2', sessionID: 'opencode-native-1', messageID: 'assistant-1', type: 'tool', callID: 'call-1',
    tool: 'exec_memory_overview',
    state: { status: 'completed', title: '', input: { scope: 'all' }, output: '{}', metadata: { truncated: false } },
  };
  await harness.emitEvent()({ type: 'message.updated', properties: { info } });
  harness.setMessages([{ info, parts: [toolPart] }]);
  await harness.emitEvent()({ type: 'session.idle', properties: { sessionID: 'opencode-native-1' } });
  const titles = harness.events.flatMap((entry) => (
    entry.event.kind === 'item_upsert' && entry.event.semanticType === 'tool.call' ? [entry.event.title] : []
  ));
  assert.deepEqual(titles, ['exec_memory_overview']);
});
