/** Claude Agent SDK pack tests with a fixture-shaped in-memory SDK query. */

import assert from 'node:assert/strict';
import test from 'node:test';

import type {
  CanUseTool,
  Options,
  Query,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';

import {
  AdapterError,
  type AdapterEvent,
  type AdapterSession,
  type FlowControlledAdapterEventSink,
} from '../src/harness-host/adapter.js';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';
import type { ClaudeCodeDetection } from '../src/harness-host/packs/claude_code/settings.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import type { HarnessRuntimeEventDraft } from '../src/harness-host/runtimeEvent.js';
import type { ArtifactContentClient } from '../src/harness-host/transcriptV2.js';
import { assertTaskLifecycleContract } from './integration/taskLifecycleContract.js';
import { assertUnexpectedBindingExitSettlesTurn } from './support/turnTerminalConformance.js';

const WORKTREE = '/tmp/exec-worktree';
const NATIVE_SESSION_ID = '7f510e62-c616-4249-b902-a236fd2a3d90';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Recorded {
  sessionId: string | null;
  eventId: string;
  runtime?: HarnessRuntimeEventDraft;
  event: HarnessEvent;
}

class FakeQuery {
  readonly seenInput: SDKUserMessage[] = [];
  readonly initializationResult = async () => ({
    commands: [
      { name: 'review', description: 'Review this change', argumentHint: '[focus]' },
      { name: 'status', description: 'Show session status' },
    ],
    models: [
      {
        value: 'claude-opus-4-6',
        displayName: 'Claude Opus 4.6',
        description: 'Best for complex work',
      },
      { value: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6' },
    ],
  });

  interrupted = false;
  closed = false;
  private readonly messages: SDKMessage[] = [];
  private readonly waiters: Array<(result: IteratorResult<SDKMessage>) => void> = [];

  /**
   * Like the real Claude Code CLI, `init` is announced only once the first
   * prompt arrives. A fake that announced it eagerly hid a 15 second hang.
   */
  constructor(
    input: AsyncIterable<SDKUserMessage>,
    private readonly nativeSessionId: string,
  ) {
    void this.readInput(input);
  }

  async interrupt(): Promise<void> {
    this.interrupted = true;
  }

  close(): void {
    this.closed = true;
    for (const resolve of this.waiters.splice(0))
      resolve({ value: undefined as unknown as SDKMessage, done: true });
  }

  emit(next: SDKMessage): void {
    const resolve = this.waiters.shift();
    if (resolve) resolve({ value: next, done: false });
    else this.messages.push(next);
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: (): Promise<IteratorResult<SDKMessage>> => {
        const next = this.messages.shift();
        if (next) return Promise.resolve({ value: next, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as unknown as SDKMessage, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }

  private async readInput(input: AsyncIterable<SDKUserMessage>): Promise<void> {
    for await (const prompt of input) {
      if (this.seenInput.length === 0) this.announceInit();
      this.seenInput.push(prompt);
    }
  }

  announceInit(sessionId: string = this.nativeSessionId): void {
    this.emit(message({ type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-opus-4-6' }));
  }
}

function setup(
  detection?: Partial<ClaudeCodeDetection>,
  emitV2?: FlowControlledAdapterEventSink,
  content?: ArtifactContentClient,
) {
  const events: Recorded[] = [];
  let query!: FakeQuery;
  let sdkOptions: Options | undefined;
  const adapter = new ClaudeCodeAdapter({
    emit: (sessionId, payload) => events.push({ sessionId, ...payload }),
    emitV2,
    content,
    executablePath: '/usr/local/bin/claude',
    queryFactory: ({ prompt, options }) => {
      assert.notEqual(typeof prompt, 'string', 'the session must remain an input stream');
      sdkOptions = options;
      query = new FakeQuery(prompt as AsyncIterable<SDKUserMessage>, options?.resume ?? options?.sessionId ?? NATIVE_SESSION_ID);
      return query as unknown as Query;
    },
    detectFn: async () => ({
      installed: true,
      executablePath: '/usr/local/bin/claude',
      version: '2.1.220',
      configPath: '/home/example/.claude/settings.json',
      configPresent: true,
      ...detection,
    }),
  });
  return {
    adapter,
    events,
    get query() {
      return query;
    },
    get sdkOptions() {
      return sdkOptions;
    },
  };
}

function recordingV2Sink(events: Recorded[]): FlowControlledAdapterEventSink {
  const record = (sessionId: string | null, payload: AdapterEvent) => {
    events.push({ sessionId, ...payload });
  };
  return {
    emitDurable: async (sessionId, payload) => record(sessionId, payload),
    emitCoalesced: record,
    tryEmitTransient: (sessionId, payload) => {
      record(sessionId, payload);
      return true;
    },
  };
}

async function open(harness: ReturnType<typeof setup>) {
  return harness.adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
  });
}

test('Claude Agent captures the native session, catalog, and native slash commands', async () => {
  const harness = setup();
  const ready = await open(harness);

  assert.match(ready.session.nativeSessionId ?? '', UUID);
  assert.equal(harness.sdkOptions?.sessionId, ready.session.nativeSessionId);
  assert.equal(harness.sdkOptions?.resume, undefined);
  assert.deepEqual(
    ready.models.map((model) => model.id),
    ['claude-opus-4-6', 'claude-sonnet-4-6'],
  );
  assert.deepEqual(
    ready.commands.map((command) => command.slash),
    ['/review', '/status'],
  );
  assert.equal(ready.commands[0]?.argumentHint, '[focus]');
  assert.equal(harness.sdkOptions?.persistSession, true);
  assert.equal(harness.sdkOptions?.includePartialMessages, true);
  assert.equal(harness.sdkOptions?.pathToClaudeCodeExecutable, '/usr/local/bin/claude');
  await harness.adapter.close(ready.session);
});

test('Claude Agent keeps a routine unmapped SDK notification out of the transcript', async () => {
  const harness = setup();
  const ready = await open(harness);

  harness.query.emit(message({
    type: 'future_message',
    content: 'private vendor payload',
    authorization: 'Bearer must-not-reach-the-transcript',
  }));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(harness.events.length, 0, 'a routine unmapped notification must not surface a transcript fault');
  assert.doesNotMatch(JSON.stringify(harness.events), /private vendor|must-not-reach/);
  await harness.adapter.close(ready.session);
});

test('Claude Agent marks an unexpected SDK stream end as a terminal binding exit', async () => {
  const harness = setup();
  await harness.adapter.create({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    bindingGeneration: 1,
  });

  harness.query.close();
  await new Promise((resolve) => setImmediate(resolve));

  await assertUnexpectedBindingExitSettlesTurn(harness.events, 'claude_code', 'stream_error');
});

test('Claude Agent restores only the exact persisted native session', async () => {
  const harness = setup();
  const ready = await harness.adapter.resume({
    bindingGeneration: 1, sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    nativeSessionId: NATIVE_SESSION_ID,
  });

  assert.equal(harness.sdkOptions?.resume, NATIVE_SESSION_ID);
  assert.equal(ready.session.nativeSessionId, NATIVE_SESSION_ID);
  await harness.adapter.close(ready.session);
});

test('Claude Agent opens before any prompt, because the CLI only announces init after the first one', async () => {
  const harness = setup();
  const ready = await open(harness);

  assert.equal(harness.query.seenInput.length, 0, 'no prompt was needed to open the session');
  assert.match(ready.session.nativeSessionId ?? '', UUID);

  await harness.adapter.send(ready.session, 'hello');
  await flush();
  assert.equal(harness.query.closed, false, 'the matching init that follows the first prompt is accepted');
  await harness.adapter.close(ready.session);
});

test('Claude Agent closes a session whose CLI opened a different native conversation', async () => {
  const harness = setup();
  await harness.adapter.resume({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    nativeSessionId: 'expected-session',
    bindingGeneration: 1,
  });

  harness.query.announceInit('some-other-session');
  await flush();

  // A mismatched durable id is never silently accepted.
  assert.equal(harness.query.closed, true);
});

test('user text and selected native Claude commands enter the SDK unchanged', async () => {
  const harness = setup();
  const ready = await open(harness);
  const exact = '  Fix /auth\nwithout changing its public API. 😀  ';
  await harness.adapter.send(ready.session, exact);
  await flush();
  await harness.adapter.invokeCommand(ready.session, ready.commands[0]!, 'only unit tests');
  await flush();

  assert.equal(harness.query.seenInput[0]?.message.content, exact);
  assert.deepEqual(harness.query.seenInput[0]?.origin, { kind: 'human' });
  assert.equal(harness.query.seenInput[1]?.message.content, '/review only unit tests');
  await harness.adapter.close(ready.session);
});

test('the SDK stream maps deltas, messages, tool activity, turn state, and usage', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.events.length = 0;
  await harness.adapter.send(ready.session, 'Make the change');
  harness.query.emit(
    message({
      type: 'stream_event',
      uuid: 'assistant-1',
      event: {
        type: 'content_block_delta',
        delta: { type: 'text_delta', text: 'Done' },
      },
    }),
  );
  harness.query.emit(
    message({
      type: 'assistant',
      uuid: 'assistant-1',
      message: {
        content: [
          { type: 'text', text: 'Done' },
          { type: 'tool_use', id: 'tool-1', name: 'Edit' },
        ],
      },
    }),
  );
  harness.query.emit(
    message({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1' }] },
    }),
  );
  harness.query.emit(
    message({
      type: 'result',
      is_error: false,
      usage: { input_tokens: 12, output_tokens: 5, cache_read_input_tokens: 3 },
    }),
  );
  await flush();

  assert.deepEqual(
    harness.events.map((entry) => entry.event.kind),
    [
      'turn',
      'phase_changed',
      'message_delta',
      'message_completed',
      'activity',
      'activity',
      'turn',
      'phase_changed',
      'usage',
    ],
  );
  assert.equal((harness.events[2]?.event as { text: string }).text, 'Done');
  assert.equal((harness.events[3]?.event as { text: string }).text, 'Done');
  assert.deepEqual(harness.events.at(-1)?.event, {
    kind: 'usage',
    scope: 'turn',
    aggregation: 'incremental',
    inputTokens: 12,
    outputTokens: 5,
    cachedReadTokens: 3,
  });
  assertTaskLifecycleContract(harness.events, { terminalStatus: 'completed' });
  assert.equal(new Set(harness.events.map((entry) => entry.eventId)).size, harness.events.length);
  await harness.adapter.close(ready.session);
});

test('legacy tool activity keeps the tool name when the result arrives', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.events.length = 0;
  await harness.adapter.send(ready.session, 'Make the change');
  harness.query.emit(message({
    type: 'assistant',
    uuid: 'assistant-legacy-tool',
    message: { content: [{ type: 'tool_use', id: 'tool-legacy', name: 'Bash' }] },
  }));
  harness.query.emit(message({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool-legacy', is_error: true }] },
  }));
  await flush();

  const activity = harness.events
    .map((entry) => entry.event)
    .filter((event) => event.kind === 'activity');
  assert.deepEqual(activity.map((event) => [event.label, event.status]), [
    ['Bash', 'started'],
    ['Bash', 'failed'],
  ]);
  await harness.adapter.close(ready.session);
});

test('Claude Code V2 preserves stable tool identity, exact input, and exact output', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'conversation-v2',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  await harness.adapter.send(ready.session, 'Make the change');
  events.length = 0;
  harness.query.emit(
    message({
      type: 'assistant',
      uuid: 'assistant-v2',
      message: {
        content: [
          { type: 'text', text: 'I will update it.' },
          { type: 'tool_use', id: 'tool-v2', name: 'Edit', input: { path: 'src/a.ts' } },
        ],
      },
    }),
  );
  harness.query.emit(
    message({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tool-v2', content: { changed: true } },
        ],
      },
    }),
  );
  await flush();

  const upserts = events
    .map((entry) => entry.event)
    .filter((event) => event.kind === 'item_upsert');
  assert.deepEqual(
    upserts.map((event) => [event.canonicalKey, event.revision]),
    [
      ['message/assistant-v2', 1],
      ['tool/tool-v2', 0],
      ['tool/tool-v2', 1],
    ],
  );
  const completedTool = upserts[2];
  assert.equal(completedTool?.kind, 'item_upsert');
  if (completedTool?.kind !== 'item_upsert') assert.fail('expected a tool item upsert');
  assert.deepEqual(completedTool.blocks.map((block) => block.storage), [
    { kind: 'inline_json', value: { path: 'src/a.ts' } },
    { kind: 'inline_json', value: { changed: true } },
  ]);
  await harness.adapter.close(ready.session);
});

test('Claude Code releases tool snapshots after the result and session close', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'conversation-tool-retention',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  const native = ready.session as AdapterSession & { toolSnapshots: Map<string, unknown> };

  harness.query.emit(message({
    type: 'assistant',
    uuid: 'assistant-tool-retention',
    message: { content: [{ type: 'tool_use', id: 'tool-completed', name: 'Read', input: { path: 'a.ts' } }] },
  }));
  harness.query.emit(message({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool-completed', content: 'done' }] },
  }));
  await flush();
  assert.equal(native.toolSnapshots.size, 0, 'completed tools must release their input snapshot');

  harness.query.emit(message({
    type: 'assistant',
    uuid: 'assistant-tool-open',
    message: { content: [{ type: 'tool_use', id: 'tool-open', name: 'Edit', input: { path: 'b.ts' } }] },
  }));
  await flush();
  await harness.adapter.close(ready.session);
  assert.equal(native.toolSnapshots.size, 0, 'session close must release unfinished tool snapshots');
});

test('Claude Code V2 stops reading the native stream while a durable item is backpressured', async () => {
  const durable: AdapterEvent[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sink: FlowControlledAdapterEventSink = {
    emitDurable: async (_sessionId, payload) => {
      durable.push(payload);
      if (payload.event.kind === 'item_upsert' && durable.filter(
        (entry) => entry.event.kind === 'item_upsert',
      ).length === 1) await gate;
    },
    emitCoalesced: () => undefined,
    tryEmitTransient: () => true,
  };
  const harness = setup(undefined, sink);
  const ready = await harness.adapter.create({
    sessionId: 'conversation-pressure',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  await harness.adapter.send(ready.session, 'Make the change');
  durable.length = 0;
  harness.query.emit(
    message({
      type: 'assistant',
      uuid: 'assistant-pressure',
      message: { content: [{ type: 'text', text: 'First' }] },
    }),
  );
  harness.query.emit(
    message({
      type: 'assistant',
      uuid: 'assistant-after-pressure',
      message: { content: [{ type: 'text', text: 'Second' }] },
    }),
  );
  await flush();

  assert.deepEqual(
    durable.filter((entry) => entry.event.kind === 'item_upsert').map((entry) => entry.event.kind),
    ['item_upsert'],
  );
  release();
  await flush();
  assert.equal(durable.filter((entry) => entry.event.kind === 'item_upsert').length, 2);
  await harness.adapter.close(ready.session);
});

test('Claude Code V2 bounds oversized assistant text without storing a private file', async () => {
  const events: Recorded[] = [];
  const order: string[] = [];
  let streamedBytes = 0;
  let opened: Parameters<ArtifactContentClient['open']>[0] | undefined;
  const sink = recordingV2Sink(events);
  const flow: FlowControlledAdapterEventSink = {
    ...sink,
    emitDurable: async (sessionId, payload) => {
      order.push(`event:${payload.event.kind}`);
      await sink.emitDurable(sessionId, payload);
    },
  };
  const content: ArtifactContentClient = {
    open: async (request) => {
      opened = request;
      order.push('content:open');
      return {
        write: async (chunk) => {
          streamedBytes += chunk.byteLength;
        },
        close: async () => ({
          op: 'content.finalized',
          sessionId: request.sessionId,
          artifactStreamKey: request.artifactStreamKey,
          artifactId: 'artifact-1',
          byteCount: streamedBytes,
          complete: true,
        }),
        abort: async () => ({
          op: 'content.finalized',
          sessionId: request.sessionId,
          artifactStreamKey: request.artifactStreamKey,
          byteCount: streamedBytes,
          complete: false,
        }),
      };
    },
  };
  const harness = setup(undefined, flow, content);
  const ready = await harness.adapter.create({
    sessionId: 'conversation-large',
    bindingGeneration: 3,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  await harness.adapter.send(ready.session, 'Write a large response', { execTurnId: 'turn-large' });
  events.length = 0;
  order.length = 0;
  const body = 'x'.repeat(70 * 1024);
  harness.query.emit(
    message({
      type: 'assistant',
      uuid: 'assistant-large',
      message: { content: [{ type: 'text', text: body }] },
    }),
  );
  await flush();

  assert.deepEqual(order, ['event:item_upsert']);
  assert.equal(streamedBytes, 0);
  assert.equal(opened, undefined);
  const owner = events.find((entry) => entry.event.kind === 'item_upsert')?.event;
  assert.equal(owner?.kind, 'item_upsert');
  if (owner?.kind !== 'item_upsert') assert.fail('expected a large assistant owner item');
  assert.equal(owner.blocks?.[0]?.storage.kind, 'inline_text');
  if (owner.blocks?.[0]?.storage.kind !== 'inline_text') assert.fail('expected bounded inline text');
  assert.ok(Buffer.byteLength(owner.blocks[0].storage.text) <= 64 * 1024);
  assert.match(owner.blocks[0].storage.text, /bytes omitted/);
  await harness.adapter.close(ready.session);
});

test('Claude Code V2 canonical keys are identical across fresh SDK sessions', async () => {
  const run = async (): Promise<string[]> => {
    const events: Recorded[] = [];
    const harness = setup(undefined, recordingV2Sink(events));
    const ready = await harness.adapter.create({
      sessionId: 'identity-check',
      bindingGeneration: 1,
      threadId: 'thread-1',
      worktreePath: WORKTREE,
      transcriptProtocol: 'v2',
    });
    await harness.adapter.send(ready.session, 'Check identity');
    events.length = 0;
    harness.query.emit(message({
      type: 'assistant',
      uuid: 'assistant-stable',
      message: {
        content: [{ type: 'tool_use', id: 'tool-stable', name: 'Read', input: { path: 'a.ts' } }],
      },
    }));
    await flush();
    await harness.adapter.close(ready.session);
    return events.flatMap((entry) => entry.event.kind === 'item_upsert'
      ? [entry.event.canonicalKey]
      : []);
  };

  assert.deepEqual(await run(), await run());
});

test('Claude command updates replace only the active harness command list', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.events.length = 0;
  harness.query.emit(
    message({
      type: 'system',
      subtype: 'commands_changed',
      commands: [{ name: 'security-review', description: 'Review security' }],
    }),
  );
  await flush();

  const change = harness.events.find((entry) => entry.event.kind === 'commands_changed');
  assert.ok(change);
  assert.deepEqual(
    (change.event as { commands: Array<{ slash: string }> }).commands.map(
      (command) => command.slash,
    ),
    ['/security-review'],
  );
  await harness.adapter.invokeCommand(ready.session, ready.commands[0]!).then(
    () => assert.fail('stale commands must not execute'),
    (error: unknown) => assert.equal((error as AdapterError).code, 'unsupported_capability'),
  );
  await harness.adapter.close(ready.session);
});

test('native tool approval is fail-closed and resolves only after the user responds', async () => {
  const harness = setup();
  const ready = await open(harness);
  const callback = harness.sdkOptions?.canUseTool as CanUseTool;
  assert.ok(callback);
  const controller = new AbortController();
  const decision = callback('Bash', { command: 'npm test' }, {
    requestId: 'permission-1',
    title: 'Run tests?',
    description: 'Runs the project test suite.',
    signal: controller.signal,
  } as Parameters<CanUseTool>[2]);
  await flush();

  const request = harness.events.find((entry) => entry.event.kind === 'approval_request');
  assert.ok(request);
  assert.equal(
    (request.event as { nativeRequestId: string }).nativeRequestId,
    'approval:permission-1',
  );
  await harness.adapter.respond(ready.session, 'approval:permission-1', { allow: true });
  assert.equal((await decision!)?.behavior, 'allow');

  const denied = callback!('Bash', {}, {
    requestId: 'permission-2',
    signal: controller.signal,
  } as Parameters<CanUseTool>[2]);
  await harness.adapter.close(ready.session);
  assert.equal((await denied)?.behavior, 'deny');
});

test('Claude detection does not inspect credentials and reports a missing command safely', async () => {
  const harness = setup({ installed: false, configPresent: false });
  const inventory = await harness.adapter.detect({});
  assert.equal(inventory.readiness, 'not_installed');
  assert.equal(inventory.configuration.find((target) => target.id === 'api_key')?.satisfied, false);

  const error = await harness.adapter
    .send({ sessionId: 'unknown' } as AdapterSession, 'hello')
    .then(
      () => assert.fail('must reject'),
      (reason: unknown) => reason as AdapterError,
    );
  assert.equal(error.code, 'unknown_session');
});

test('Claude Agent appends browser instructions to systemPrompt preset when the exec MCP server is attached', async () => {
  const previousCommand = process.env.EXEC_MCP_COMMAND;
  const previousSocket = process.env.EXEC_MCP_SOCKET;
  try {
    process.env.EXEC_MCP_COMMAND = '/Applications/Exec.app/Contents/MacOS/exec-mcp';
    process.env.EXEC_MCP_SOCKET = '/tmp/exec-test/mcp.sock';
    const harness = setup();
    const ready = await open(harness);
    const systemPrompt = harness.sdkOptions?.systemPrompt as { type: string; preset: string; append?: string } | undefined;
    assert.equal(systemPrompt?.type, 'preset');
    assert.equal(systemPrompt?.preset, 'claude_code');
    assert.match(systemPrompt?.append ?? '', /Exec built-in browser/);
    await harness.adapter.close(ready.session);
  } finally {
    if (previousCommand !== undefined) process.env.EXEC_MCP_COMMAND = previousCommand;
    else delete process.env.EXEC_MCP_COMMAND;
    if (previousSocket !== undefined) process.env.EXEC_MCP_SOCKET = previousSocket;
    else delete process.env.EXEC_MCP_SOCKET;
  }
});

test('Claude Agent omits append from systemPrompt preset when the exec MCP server is absent', async () => {
  const previousCommand = process.env.EXEC_MCP_COMMAND;
  const previousSocket = process.env.EXEC_MCP_SOCKET;
  try {
    delete process.env.EXEC_MCP_COMMAND;
    delete process.env.EXEC_MCP_SOCKET;
    const harness = setup();
    const ready = await open(harness);
    const systemPrompt = harness.sdkOptions?.systemPrompt as { type: string; preset: string; append?: string } | undefined;
    assert.equal(systemPrompt?.type, 'preset');
    assert.equal(systemPrompt?.preset, 'claude_code');
    assert.equal(systemPrompt?.append, undefined);
    await harness.adapter.close(ready.session);
  } finally {
    if (previousCommand !== undefined) process.env.EXEC_MCP_COMMAND = previousCommand;
    else delete process.env.EXEC_MCP_COMMAND;
    if (previousSocket !== undefined) process.env.EXEC_MCP_SOCKET = previousSocket;
    else delete process.env.EXEC_MCP_SOCKET;
  }
});

function message(value: Record<string, unknown>): SDKMessage {
  return value as unknown as SDKMessage;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test('Claude Code V2 keeps delegate worker refs beside a spilled delegate result', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'conversation-delegate', bindingGeneration: 1, threadId: 'thread-1',
    worktreePath: WORKTREE, transcriptProtocol: 'v2',
  });
  await harness.adapter.send(ready.session, 'Delegate');
  events.length = 0;
  harness.query.emit(message({
    type: 'assistant', uuid: 'assistant-d',
    message: { content: [{ type: 'tool_use', id: 'tool-d', name: 'mcp__exec__orchestration_delegate', input: { items: [] } }] },
  }));
  const text = JSON.stringify({ receipts: [{ workerId: 'w_1', state: 'starting' }], pad: 'x'.repeat(200_000) });
  harness.query.emit(message({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool-d', content: [{ type: 'text', text }] }] },
  }));
  await flush();
  const done = events.map((e) => e.event).filter((e) => e.kind === 'item_upsert' && e.revision === 1).pop();
  if (done?.kind !== 'item_upsert') assert.fail('expected completed tool upsert');
  const block = done.blocks.find((b) => b.semanticType === 'personal.delegation.refs');
  assert.deepEqual(block?.storage, { kind: 'inline_json', value: { workerIds: ['w_1'] } });
  await harness.adapter.close(ready.session);
});
