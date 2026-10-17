/**
 * Pi pack tests replay a documented JSONL exchange rather than a hand-written API.
 *
 * Two fixtures, two different kinds of trust:
 *
 * - `handshake.ndjson` holds synthetic replies to the three commands Exec sends
 *   when it opens a session. Those are request/response pairs whose contents are
 *   chosen by the test, and nothing about streaming depends on them.
 * - `tool-stream.ndjson` is a real `pi --mode rpc` recording, and it is the only
 *   source for what Pi pushes. Streaming assertions must never be written by
 *   hand: the fixture that was, described a frame Pi does not emit, and the pack
 *   dropped every delta in production while this suite stayed green.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  AdapterError,
  type AdapterEvent,
  type AdapterSession,
  type FlowControlledAdapterEventSink,
} from '../src/harness-host/adapter.js';
import { PiAdapter } from '../src/harness-host/packs/pi/index.js';
import type { PiDetection } from '../src/harness-host/packs/pi/settings.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import type { HarnessRuntimeEventDraft } from '../src/harness-host/runtimeEvent.js';
import type { JsonRpcChannel } from '../src/harness-host/transport/jsonRpc.js';
import { assertTaskLifecycleContract } from './integration/taskLifecycleContract.js';
import { assertUnexpectedBindingExitSettlesTurn } from './support/turnTerminalConformance.js';

const HANDSHAKE = readFileSync(join(import.meta.dirname, 'golden/pi/handshake.ndjson'), 'utf8')
  .trim()
  .split('\n');
/** Everything Pi pushed during a recorded tool-using task, in recorded order. */
const RECORDED_STREAM = readFileSync(join(import.meta.dirname, 'golden/pi/tool-stream.ndjson'), 'utf8')
  .trim()
  .split('\n')
  .filter((line) => (JSON.parse(line) as { type?: string }).type !== 'response');
/** The tool call the recording actually made. */
const RECORDED_TOOL_ID = (() => {
  for (const line of RECORDED_STREAM) {
    const frame = JSON.parse(line) as { type?: string; toolCallId?: string };
    if (frame.type === 'tool_execution_start' && frame.toolCallId) return frame.toolCallId;
  }
  throw new Error('the recording no longer contains a tool call');
})();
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
    for (const line of HANDSHAKE) {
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
  async replay(line: string): Promise<void> {
    await this.lineHandler?.(line);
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
  runtime?: HarnessRuntimeEventDraft;
  event: HarnessEvent;
}

function setup(
  detection?: Partial<PiDetection>,
  emitV2?: FlowControlledAdapterEventSink,
) {
  const events: Recorded[] = [];
  let channel!: ReplayChannel;
  const adapter = new PiAdapter({
    emit: (sessionId, payload) => events.push({ sessionId, ...payload }),
    emitV2,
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
    bindingGeneration: 1, sessionId: 'unknown-model',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
  });
  assert.equal(ready.session.modelId, null);
});

test('Pi keeps a routine unmapped JSONL notification out of the transcript', async () => {
  const harness = setup();
  await open(harness);

  await harness.channel.replay(JSON.stringify({
    type: 'model_capabilities_changed',
    content: 'private vendor payload',
    authorization: 'Bearer must-not-reach-the-transcript',
  }));

  assert.equal(harness.events.length, 0, 'a routine unmapped notification must not surface a transcript fault');
  assert.doesNotMatch(JSON.stringify(harness.events), /private vendor|must-not-reach/);
});

test('Pi marks an unexpected RPC channel close as a terminal binding exit', async () => {
  const harness = setup();
  await harness.adapter.create({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    bindingGeneration: 1,
  });

  harness.channel.exit();
  await new Promise((resolve) => setImmediate(resolve));

  await assertUnexpectedBindingExitSettlesTurn(harness.events, 'pi', 'process_exit');
});

test('Pi restore uses the documented session switch command and never creates a replacement conversation', async () => {
  const harness = setup();
  const ready = await harness.adapter.resume({
    bindingGeneration: 1, sessionId: 'conversation-1',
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
  await harness.adapter.send(ready.session, exact, { execTurnId: 'exec-turn-1' });
  for (const line of RECORDED_STREAM) await harness.channel.replay(line);
  await harness.adapter.invokeCommand(
    ready.session,
    ready.commands[0],
    'only unit tests',
    { execTurnId: 'exec-turn-2' },
  );

  const prompts = harness.channel.requestsFor('prompt');
  assert.equal(prompts[0].message, exact);
  assert.equal(prompts[1].message, '/fix-tests only unit tests');
});

test('recorded Pi stream maps to message, activity, turn, and phase events', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.events.length = 0;
  await harness.adapter.send(ready.session, 'Run the fixture', { execTurnId: 'exec-turn-1' });
  for (const line of RECORDED_STREAM) await harness.channel.replay(line);

  const kinds = harness.events.map((entry) => entry.event.kind);
  // A task is bracketed by its turn and phase, whatever happens inside it.
  assert.deepEqual(kinds.slice(0, 2), ['turn', 'phase_changed']);
  assert.deepEqual(kinds.slice(-2), ['turn', 'phase_changed']);
  assert.ok(kinds.includes('activity'), 'the recorded tool call is reported');

  // Every assistant message shows its text before it is stored, and the stored
  // text is exactly what was shown.
  let live = '';
  let completions = 0;
  for (const { event } of harness.events) {
    if (event.kind === 'message_delta') live += event.text;
    if (event.kind !== 'message_completed') continue;
    completions += 1;
    assert.ok(live.length > 0, 'a message was stored without ever being shown');
    assert.equal(event.text, live, 'the stored message repeats the live text exactly');
    live = '';
  }
  assert.equal(completions, 2, 'the recording commits two assistant messages');
  assert.equal(live, '', 'no live text is left over after the last stored message');
  assert.equal(new Set(harness.events.map((entry) => entry.eventId)).size, harness.events.length);
});

test('Pi forwards final per-response usage and retains its USD calculation as an estimate', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.events.length = 0;
  await harness.adapter.send(ready.session, 'Run the fixture', { execTurnId: 'exec-turn-1' });
  for (const line of RECORDED_STREAM) await harness.channel.replay(line);

  const usage = harness.events
    .map((entry) => entry.event)
    .filter((event) => event.kind === 'usage');
  assert.deepEqual(usage, [
    {
      kind: 'usage',
      scope: 'turn',
      aggregation: 'incremental',
      inputTokens: 10,
      outputTokens: 105,
      cachedReadTokens: 0,
      cachedWriteTokens: 2_102,
      reasoningOutputTokens: 48,
      totalTokens: 2_217,
      costSource: 'harness_estimated',
      inputCostUsdMicros: 30,
      outputCostUsdMicros: 1_575,
      cachedReadCostUsdMicros: 0,
      cachedWriteCostUsdMicros: 7_883,
      totalCostUsdMicros: 9_488,
    },
    {
      kind: 'usage',
      scope: 'turn',
      aggregation: 'incremental',
      inputTokens: 6,
      outputTokens: 10,
      cachedReadTokens: 1_591,
      cachedWriteTokens: 448,
      totalTokens: 2_055,
      costSource: 'harness_estimated',
      inputCostUsdMicros: 18,
      outputCostUsdMicros: 150,
      cachedReadCostUsdMicros: 477,
      cachedWriteCostUsdMicros: 1_680,
      totalCostUsdMicros: 2_325,
    },
  ]);
});

test('Pi V2 maps recorded output to stable current-state items', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  await harness.adapter.create({
    sessionId: 'conversation-v2',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  events.length = 0;
  const session = { sessionId: 'conversation-v2' } as AdapterSession;
  await harness.adapter.send(session, 'Run the fixture', { execTurnId: 'exec-turn-1' });
  for (const line of RECORDED_STREAM) {
    await harness.channel.replay(line);
  }

  const upserts = events
    .map((entry) => entry.event)
    .filter((event) => event.kind === 'item_upsert');
  // Ordering follows the recording: the first message's thinking and then the
  // message are stored before the tool it asked for runs, and the tool is opened
  // at revision 0 and completed at 1.
  assert.deepEqual(
    upserts.map((event) => [
      event.kind === 'item_upsert' ? event.semanticType : '',
      event.revision,
    ]),
    [
      ['assistant.reasoning', 1],
      ['assistant.message', 1],
      ['tool.call', 0],
      ['tool.call', 1],
      ['assistant.message', 1],
    ],
  );
  assert.deepEqual(
    upserts
      .filter((event) => event.kind === 'item_upsert' && event.semanticType === 'tool.call')
      .map((event) => (event.kind === 'item_upsert' ? event.canonicalKey : '')),
    [`tool/${RECORDED_TOOL_ID}`, `tool/${RECORDED_TOOL_ID}`],
    'the tool item is keyed by the id Pi assigned it',
  );

  // Each stored assistant message carries the text its own deltas carried, under
  // the same item id, so a live tail is replaced rather than duplicated.
  const live = new Map<string, string>();
  for (const { event } of events) {
    if (event.kind !== 'message_delta') continue;
    live.set(event.itemId, `${live.get(event.itemId) ?? ''}${event.text}`);
  }
  const messages = upserts.filter(
    (event) => event.kind === 'item_upsert' && event.semanticType === 'assistant.message',
  );
  assert.equal(messages.length, live.size, 'one stored message per streamed message');
  for (const event of messages) {
    if (event.kind !== 'item_upsert') assert.fail('expected an item upsert');
    assert.deepEqual(
      event.blocks[0]?.storage,
      { kind: 'inline_text', text: live.get(event.nativeItemId ?? '') },
      `${event.canonicalKey} must store the text it streamed`,
    );
  }

  events.length = 0;
  await harness.channel.replay(JSON.stringify({
    type: 'tool_execution_start',
    toolCallId: 'tool-exact',
    toolName: 'bash',
    args: { command: 'npm test' },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  await harness.channel.replay(JSON.stringify({
    type: 'tool_execution_end',
    toolCallId: 'tool-exact',
    toolName: 'bash',
    isError: false,
    result: { output: '307 passed' },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  const completedTool = events
    .map((entry) => entry.event)
    .find((event) => event.kind === 'item_upsert' && event.revision === 1);
  assert.equal(completedTool?.kind, 'item_upsert');
  if (completedTool?.kind !== 'item_upsert') assert.fail('expected a completed tool item');
  assert.deepEqual(completedTool.blocks.map((block) => block.storage), [
    { kind: 'inline_json', value: { command: 'npm test' } },
    { kind: 'inline_json', value: { output: '307 passed' } },
  ]);
});

test('Pi V2 canonical keys are identical across fresh RPC processes', async () => {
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
    events.length = 0;
    await harness.adapter.send(ready.session, 'Run the fixture', { execTurnId: 'exec-turn-1' });
    for (const line of RECORDED_STREAM) {
      await harness.channel.replay(line);
    }
    return events.flatMap((entry) => entry.event.kind === 'item_upsert'
      ? [entry.event.canonicalKey]
      : []);
  };

  assert.deepEqual(await run(), await run());
});

test('Pi retry iterations retain one Exec task and duplicate settlement is idempotent', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'retry-v2',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  events.length = 0;
  await harness.adapter.send(ready.session, 'Retry safely', { execTurnId: 'exec-retry-1' });
  const failed = {
    role: 'assistant', content: [], timestamp: 1, stopReason: 'error',
  };
  const completed = {
    role: 'assistant', content: [{ type: 'text', text: 'Recovered' }],
    timestamp: 2, stopReason: 'stop',
  };
  for (const frame of [
    { type: 'agent_start' },
    { type: 'turn_start' },
    { type: 'turn_end', message: failed, toolResults: [] },
    { type: 'agent_end', messages: [failed], willRetry: true },
    { type: 'agent_start' },
    { type: 'turn_start' },
    { type: 'message_end', message: completed },
    { type: 'turn_end', message: completed, toolResults: [] },
    { type: 'agent_end', messages: [completed], willRetry: false },
    { type: 'agent_settled' },
    { type: 'agent_settled' },
  ]) {
    await harness.channel.replay(JSON.stringify(frame));
  }

  assertTaskLifecycleContract(events, { terminalStatus: 'completed' });
  assert.equal(
    events.filter(({ event }) => event.kind === 'turn').length,
    2,
    'a repeated native settled signal must not create another terminal result',
  );
});

test('Pi abort settles the admitted Exec task as interrupted', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'abort-v2',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  events.length = 0;
  await harness.adapter.send(ready.session, 'Stop safely', { execTurnId: 'exec-abort-1' });
  const aborted = {
    role: 'assistant', content: [], timestamp: 3, stopReason: 'aborted',
  };
  for (const frame of [
    { type: 'agent_start' },
    { type: 'turn_start' },
    { type: 'message_end', message: aborted },
    { type: 'turn_end', message: aborted, toolResults: [] },
    { type: 'agent_end', messages: [aborted], willRetry: false },
    { type: 'agent_settled' },
  ]) {
    await harness.channel.replay(JSON.stringify(frame));
  }

  assertTaskLifecycleContract(events, { terminalStatus: 'interrupted' });
});

test('Pi process exit fails the admitted Exec task before releasing its ownership', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'exit-v2',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  events.length = 0;
  await harness.adapter.send(ready.session, 'Survive a native exit', {
    execTurnId: 'exec-exit-1',
  });
  await harness.channel.replay(JSON.stringify({ type: 'agent_start' }));

  harness.channel.exit('the Pi process exited');
  await new Promise((resolve) => setImmediate(resolve));

  assertTaskLifecycleContract(events, {
    terminalStatus: 'failed',
    execTurnId: 'exec-exit-1',
  });
  const errorIndex = events.findIndex(({ event }) => event.kind === 'error');
  const terminalIndex = events.findIndex(
    ({ event }) => event.kind === 'turn' && event.status === 'failed',
  );
  assert.ok(errorIndex >= 0 && errorIndex < terminalIndex);
});

test('Pi reloads commands after a settled run and publishes only a real native change', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;
  harness.channel.commandsOnNextRead([
    { name: 'review', description: 'Review the patch', source: 'prompt' },
  ]);
  await harness.channel.replay(JSON.stringify({ type: 'agent_settled' }));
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
  await harness.channel.replay(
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

/**
 * The ledger deduplicates transcript events on `(conversation, eventId)` for the
 * whole life of a conversation, so a pack must never reissue an id it already
 * used in an earlier run of the same conversation.
 *
 * Before the per-open event epoch, a session counter restarted at zero on every
 * resume: the second run reissued `task:1:started` and `phase-working:2`, the
 * ledger recognised both as replays, and the conversation never reported that
 * it was working even though the agent answered normally.
 */
test('a resumed Pi conversation never reissues an event id from an earlier run', async () => {
  const first = setup();
  const firstReady = await first.adapter.create({
    sessionId: 'conversation-restart',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
  });
  first.events.length = 0;
  await first.adapter.send(firstReady.session, 'First task', { execTurnId: 'exec-turn-1' });
  for (const line of RECORDED_STREAM) await first.channel.replay(line);

  // A new app run: the pack opens the same conversation again from its file.
  const second = setup();
  const secondReady = await second.adapter.resume({
    sessionId: 'conversation-restart',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    nativeSessionId: SESSION_FILE,
  });
  second.events.length = 0;
  await second.adapter.send(secondReady.session, 'Second task', { execTurnId: 'exec-turn-2' });
  for (const line of RECORDED_STREAM) await second.channel.replay(line);

  // Events that borrow a native identity (a tool call, a timestamped message)
  // repeat by design: that is the replay the ledger is right to collapse. The
  // ids this pack numbers itself must not.
  const numbered = (entries: Recorded[]): string[] => entries
    .filter((entry) => entry.event.kind === 'turn' || entry.event.kind === 'phase_changed')
    .map((entry) => entry.eventId);
  const firstIds = new Set(numbered(first.events));
  const repeated = numbered(second.events).filter((eventId) => firstIds.has(eventId));
  assert.deepEqual(repeated, [], 'a second run must not reuse ids the ledger already stored');

  // The state the Working indicator depends on must survive the second run.
  const phases = second.events
    .filter((entry) => entry.event.kind === 'phase_changed')
    .map((entry) => (entry.event as { phase: string }).phase);
  assert.ok(phases.includes('working'), 'a resumed conversation still reports that it is working');
  assert.ok(
    second.events.some((entry) => entry.event.kind === 'turn'
      && (entry.event as { status: string }).status === 'started'),
    'a resumed conversation still opens its turn',
  );
});
