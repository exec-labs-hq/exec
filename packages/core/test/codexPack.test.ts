/**
 * The Codex pack, driven by protocol captured from a real `codex app-server`.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 *
 * `test/golden/codex/*.ndjson` was recorded from codex-cli 0.145.0 and then
 * redacted and trimmed to the fields the adapter reads. Replaying real vendor
 * bytes is what makes these tests evidence rather than a restatement of the
 * adapter's own assumptions: a hand-written stub would agree with whatever the
 * adapter happens to do.
 */

import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { SpawnFn } from '../src/harness-host/transport/childProcessChannel.js';

import {
  CodexAdapter,
  CODEX_ADAPTER_VERSION,
  CODEX_INTERRUPT_DEADLINE_MS,
} from '../src/harness-host/packs/codex/index.js';
import { codexItemBlocks } from '../src/harness-host/packs/codex/adapter.js';
import { streamCodexRollout } from '../src/harness-host/packs/codex/reconcile.js';
import type { CodexThreadItem } from '../src/harness-host/packs/codex/protocol.js';
import {
  AdapterError,
  type AdapterEvent,
  type AdapterSession,
  type FlowControlledAdapterEventSink,
} from '../src/harness-host/adapter.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import type { HarnessRuntimeEventDraft } from '../src/harness-host/runtimeEvent.js';
import type { JsonRpcChannel } from '../src/harness-host/transport/jsonRpc.js';
import type { CodexDetection } from '../src/harness-host/packs/codex/settings.js';
import { assertTaskLifecycleContract } from './integration/taskLifecycleContract.js';

const GOLDEN = join(import.meta.dirname, 'golden/codex');
const HANDSHAKE = readFileSync(join(GOLDEN, 'handshake.ndjson'), 'utf8').trim().split('\n');
const TURN = readFileSync(join(GOLDEN, 'turn.ndjson'), 'utf8').trim().split('\n');
const THREAD_ID = '019fb364-8600-7862-b1ad-a44ef2f2d260';
const WORKTREE = '/tmp/exec-worktree';

/**
 * A channel that answers requests from the recorded capture.
 *
 * Replies are keyed by method rather than by arrival order, so a change in how
 * many calls the adapter makes does not silently shift the fixture alignment.
 */
class ReplayChannel implements JsonRpcChannel {
  readonly sent: Array<Record<string, unknown>> = [];
  readonly logs: string[] = [];
  private lineHandler: ((line: string) => void) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;
  private readonly repliesByMethod = new Map<string, Record<string, unknown>>();
  /** Methods to answer with an error instead of the recorded result. */
  readonly failMethods = new Map<string, { code: number; message: string }>();
  autoReply = true;

  constructor(captures: string[][]) {
    // Map recorded replies onto the request ids the fixture used.
    const idToMethod = new Map<number, string>([
      [1, 'initialize'],
      [2, 'thread/start'],
      [3, 'model/list'],
    ]);
    for (const capture of captures) {
      for (const line of capture) {
        const frame = JSON.parse(line) as Record<string, unknown>;
        if (typeof frame.id === 'number' && frame.result !== undefined) {
          // `turn/start` also used id 3 in its own capture; disambiguate by shape.
          const result = frame.result as Record<string, unknown>;
          const method =
            'turn' in result ? 'turn/start' : (idToMethod.get(frame.id) ?? `id:${frame.id}`);
          this.repliesByMethod.set(method, result);
          // `ThreadResumeResponse` and `ThreadStartResponse` are the same shape in
          // the generated schema, so one capture serves both.
          if (method === 'thread/start') this.repliesByMethod.set('thread/resume', result);
        }
      }
    }
  }

  write(line: string): void {
    const frame = JSON.parse(line) as Record<string, unknown>;
    this.sent.push(frame);
    if (!this.autoReply) return;
    const method = frame.method as string | undefined;
    if (method === undefined || frame.id === undefined) return; // notification or reply

    const failure = this.failMethods.get(method);
    if (failure) {
      this.emitRaw({ id: frame.id, error: failure });
      return;
    }
    const result = this.repliesByMethod.get(method);
    // A method with no recorded reply gets an empty result, which is what
    // `turn/interrupt` actually returns.
    this.emitRaw({ id: frame.id, result: result ?? {} });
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

  /** Replay one recorded server line verbatim. */
  replay(line: string): void {
    this.lineHandler?.(line);
  }
  emitRaw(value: unknown): void {
    this.lineHandler?.(JSON.stringify(value));
  }
  exit(reason = 'the agent process exited (code 0)'): void {
    this.exitHandler?.(reason);
  }
  requestsFor(method: string): Array<Record<string, unknown>> {
    return this.sent.filter((frame) => frame.method === method);
  }
}

interface Recorded {
  sessionId: string | null;
  eventId: string;
  runtime?: HarnessRuntimeEventDraft;
  event: HarnessEvent;
}

function setup(
  detection?: Partial<CodexDetection>,
  emitV2?: FlowControlledAdapterEventSink,
) {
  const events: Recorded[] = [];
  let channel!: ReplayChannel;
  const adapter = new CodexAdapter({
    emit: (sessionId, { eventId, event, runtime }) => events.push({ sessionId, eventId, event, runtime }),
    emitV2,
    channelFactory: () => {
      channel = new ReplayChannel([HANDSHAKE, TURN]);
      return channel;
    },
    detectFn: async () => ({
      installed: true,
      version: '0.145.0',
      versionSupported: true,
      signedIn: true,
      authMode: 'chatgpt',
      codexHome: '/Users/example/.codex',
      configPath: '/Users/example/.codex/config.toml',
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

async function open(harness: ReturnType<typeof setup>, sessionId = 'conversation-1') {
  return harness.adapter.create({ sessionId, threadId: 'thread-1', worktreePath: WORKTREE, bindingGeneration: 1 });
}

function recordingV2Sink(events: Recorded[]): FlowControlledAdapterEventSink {
  const record = (sessionId: string | null, payload: AdapterEvent) => {
    events.push({
      sessionId,
      eventId: payload.eventId,
      event: payload.event,
      runtime: payload.runtime,
    });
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

function kinds(events: Recorded[]): string[] {
  return events.map((entry) => entry.event.kind);
}

function approvalIdOf(events: Recorded[]): string {
  const approval = events.findLast((entry) => entry.event.kind === 'approval_request');
  assert(approval, 'an approval card must be emitted');
  return (approval.event as { nativeRequestId: string }).nativeRequestId;
}

// --- lifecycle ---------------------------------------------------------------

test('creating a session performs the real Codex handshake in the given worktree', async () => {
  const harness = setup();

  const ready = await open(harness);

  const methods = harness.channel.sent.map((frame) => frame.method);
  assert.deepEqual(
    methods,
    ['initialize', 'initialized', 'thread/start', 'model/list'],
    'the handshake order Codex documents must be followed exactly',
  );
  const initialize = harness.channel.requestsFor('initialize')[0];
  assert(initialize, 'initialize request must be sent');
  assert.deepEqual((initialize.params as Record<string, unknown>).clientInfo, {
    name: 'exec',
    title: 'Exec',
    version: CODEX_ADAPTER_VERSION,
  });
  const start = harness.channel.requestsFor('thread/start')[0];
  assert(start, 'thread/start request must be sent');
  assert.deepEqual(start.params, { cwd: WORKTREE }, 'the agent runs only in the validated worktree');
  assert.equal(ready.session.nativeSessionId, THREAD_ID);
  assert.equal(ready.session.worktreePath, WORKTREE);
});

/**
 * `initialized` is a notification. Sending it as a request would leave the
 * adapter waiting for a reply Codex never sends.
 */
test('initialized is sent as a notification, never as a request', async () => {
  const harness = setup();

  await open(harness);

  const initialized = harness.channel.sent.find((frame) => frame.method === 'initialized');
  assert(initialized, 'initialized must be sent');
  assert.ok(!('id' in initialized), 'initialized must carry no id');
});

test('Codex keeps a routine unmapped notification out of the transcript', async () => {
  const harness = setup();
  await open(harness);

  harness.channel.emitRaw({
    method: 'thread/name/updated',
    params: {
      threadId: THREAD_ID,
      name: 'private vendor thread title',
      authorization: 'Bearer must-not-reach-the-transcript',
    },
  });
  await new Promise((resolve) => setImmediate(resolve));

  // A routine control-plane notification must not surface a transcript fault or
  // leak its payload. It is noted to diagnostics, never rendered to the user.
  assert.equal(harness.events.length, 0, 'a routine unmapped notification must not surface a transcript fault');
  assert.doesNotMatch(JSON.stringify(harness.events), /private vendor|must-not-reach/);
});

test('the model Codex actually chose is recorded, not the one Exec asked for', async () => {
  const harness = setup();

  const ready = await harness.adapter.create({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    modelId: 'gpt-5.6-sol',
    bindingGeneration: 1,
  });

  // The recorded thread/start reply says gpt-5.6-terra.
  assert.equal(
    ready.session.modelId,
    'gpt-5.6-terra',
    "provenance must reflect Codex's answer, not Exec's request",
  );
  const start = harness.channel.requestsFor('thread/start')[0];
  assert(start, 'thread/start request must be sent');
  assert.equal((start.params as Record<string, unknown>).model, 'gpt-5.6-sol');
});

test('the model catalog comes from Codex and hides what Codex hides', async () => {
  const harness = setup();

  const ready = await open(harness);

  assert.ok(ready.models.length >= 1);
  assert.equal(ready.models[0]?.id, 'gpt-5.6-sol');
  assert.equal(ready.models[0]?.displayName, 'GPT-5.6-Sol');
  assert.equal(ready.models[0]?.isDefault, true);
});

/**
 * The effort ladder is the model's, not Exec's.
 *
 * Exec used to infer it from the model name and showed four rungs for a model
 * that has six. Two models in the same recorded catalog have different ladders
 * and different defaults, which is why nothing here can be a constant.
 */
test('each model carries the effort ladder and default Codex reported for it', async () => {
  const harness = setup();

  const ready = await open(harness);

  const sol = ready.models.find((model) => model.id === 'gpt-5.6-sol');
  const luna = ready.models.find((model) => model.id === 'gpt-5.6-luna');
  assert.deepEqual(
    sol?.efforts?.map((effort) => effort.id),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    'a rung Codex advertises must never be dropped',
  );
  assert.deepEqual(
    luna?.efforts?.map((effort) => effort.id),
    ['low', 'medium', 'high', 'xhigh', 'max'],
  );
  // Per model, inside one catalog.
  assert.equal(sol?.defaultEffort, 'low');
  assert.equal(luna?.defaultEffort, 'medium');
});

/**
 * Codex exposes no slash commands through the app-server. Shipping a hard-coded
 * list would be inventing a capability the protocol does not have.
 */
test('no commands are advertised, and the capability declaration says so', async () => {
  const harness = setup();

  const ready = await open(harness);

  assert.deepEqual(ready.commands, []);
  assert.equal(ready.capabilities.commandDiscovery, 'none');
  assert.equal(ready.capabilities.executableCommands, false);
});

test('a session whose model catalog fails is still usable', async () => {
  const probe = new ReplayChannel([HANDSHAKE, TURN]);
  probe.failMethods.set('model/list', { code: -32_603, message: 'catalog unavailable' });
  const adapter = new CodexAdapter({
    emit: () => {},
    channelFactory: () => probe,
  });

  const ready = await adapter.create({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    bindingGeneration: 1,
  });

  assert.deepEqual(ready.models, [], 'an empty selector beats refusing to open the session');
  assert.equal(ready.session.nativeSessionId, THREAD_ID);
});

test('a failed handshake surfaces user-safe copy and leaves no session behind', async () => {
  const probe = new ReplayChannel([HANDSHAKE, TURN]);
  probe.failMethods.set('thread/start', { code: -32_602, message: 'cwd is not a git repository' });
  const adapter = new CodexAdapter({ emit: () => {}, channelFactory: () => probe });

  const error = await adapter
    .create({ sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: WORKTREE, bindingGeneration: 1 })
    .then(
      () => assert.fail('must reject'),
      (reason: unknown) => reason as AdapterError,
    );

  assert.ok(error instanceof AdapterError);
  assert.equal(error.code, 'native_protocol_error');
  await assert.rejects(
    () => adapter.send({ sessionId: 'conversation-1' } as AdapterSession, 'hello'),
    /no longer connected/,
  );
});

/**
 * A thread Codex has forgotten must not silently become a new one: the user would
 * believe their history was still attached.
 */
test('a resume Codex rejects fails instead of silently starting a new thread', async () => {
  const probe = new ReplayChannel([HANDSHAKE, TURN]);
  probe.failMethods.set('thread/resume', { code: -32_602, message: 'no such thread' });
  const adapter = new CodexAdapter({ emit: () => {}, channelFactory: () => probe });

  const error = await adapter
    .resume({
      sessionId: 'conversation-1',
      threadId: 'thread-1',
      worktreePath: WORKTREE,
      nativeSessionId: 'forgotten-thread',
      bindingGeneration: 1,
    })
    .then(
      () => assert.fail('must reject'),
      (reason: unknown) => reason as AdapterError,
    );

  assert.equal(error.code, 'unknown_session');
  assert.match(error.message, /Start a new one/);
  assert.deepEqual(
    probe.sent.filter((frame) => frame.method === 'thread/start'),
    [],
    'a rejected resume must never fall back to thread/start',
  );
});

test('resume reattaches to the recorded vendor thread', async () => {
  const harness = setup();

  const ready = await harness.adapter.resume({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    nativeSessionId: THREAD_ID,
    bindingGeneration: 1,
  });

  const resume = harness.channel.requestsFor('thread/resume')[0];
  assert(resume, 'thread/resume request must be sent');
  assert.equal((resume.params as Record<string, unknown>).threadId, THREAD_ID);
  assert.equal(ready.session.nativeSessionId, THREAD_ID);
  assert.equal(harness.channel.requestsFor('thread/start').length, 0);
});

// --- the product promise -----------------------------------------------------

/** The one assertion the whole "Exec is a host, not an agent" decision rests on. */
test('the user text reaches turn/start byte for byte', async () => {
  const harness = setup();
  const ready = await open(harness);
  const exact = '  Fix /auth   and keep\nthe tests green. \u{1F600} <no rewriting>';

  await harness.adapter.send(ready.session, exact);

  const turn = harness.channel.requestsFor('turn/start')[0];
  assert(turn, 'turn/start request must be sent');
  const params = turn.params as { threadId: string; input: Array<{ type: string; text: string }> };
  assert.equal(params.threadId, THREAD_ID);
  assert.deepEqual(params.input, [{ type: 'text', text: exact }]);
});

/**
 * Without `summary`, Codex falls back to the model's own default, which is `none` for many models,
 * and sends no reasoning at all. Measured against codex-cli 0.162.1: no `summary` produced zero
 * `item/reasoning/summaryTextDelta`; `auto` streamed them.
 */
test('every turn asks Codex for reasoning summaries so the model default cannot hide them', async () => {
  const harness = setup();
  const ready = await open(harness);

  await harness.adapter.send(ready.session, 'Think about this.');

  const params = harness.channel.requestsFor('turn/start')[0]?.params as { summary?: string };
  assert.equal(params.summary, 'auto');
});

test('browser MCP steering preamble is prepended on the first turn when the exec MCP server is attached', async () => {
  const harness = setup();
  const ready = await open(harness);

  const prevCommand = process.env.EXEC_MCP_COMMAND;
  const prevSocket = process.env.EXEC_MCP_SOCKET;
  process.env.EXEC_MCP_COMMAND = '/Applications/Exec.app/Contents/MacOS/exec-mcp';
  process.env.EXEC_MCP_SOCKET = '/tmp/exec-test/mcp.sock';

  try {
    await harness.adapter.send(ready.session, 'open https://example.com');
    await harness.adapter.send(ready.session, 'read title');

    const turns = harness.channel.requestsFor('turn/start');
    const firstTurn = turns[0];
    const secondTurn = turns[1];
    assert(firstTurn?.params && secondTurn?.params);
    const firstInput = (firstTurn.params as { input: Array<{ text: string }> }).input[0]?.text;
    const secondInput = (secondTurn.params as { input: Array<{ text: string }> }).input[0]?.text;
    assert(firstInput && secondInput);

    assert.ok(firstInput.includes('## Exec built-in browser'));
    assert.ok(firstInput.endsWith('open https://example.com'));
    assert.equal(secondInput, 'read title');
  } finally {
    if (prevCommand !== undefined) process.env.EXEC_MCP_COMMAND = prevCommand;
    else delete process.env.EXEC_MCP_COMMAND;
    if (prevSocket !== undefined) process.env.EXEC_MCP_SOCKET = prevSocket;
    else delete process.env.EXEC_MCP_SOCKET;
  }
});

/**
 * A chosen effort has to reach the vendor, or the control is decoration.
 *
 * Sent per turn because that is what `TurnStartParams.effort` is - "override the
 * reasoning effort for this turn and subsequent turns" - so raising the meter
 * affects the very next message rather than only the next conversation.
 */
test('the chosen effort reaches turn/start, and nothing is sent when none was chosen', async () => {
  const harness = setup();
  const ready = await open(harness);

  await harness.adapter.send(ready.session, 'think harder', {
    execTurnId: 'turn-1',
    effort: 'ultra',
  });
  await harness.adapter.send(ready.session, 'as before', { execTurnId: 'turn-2' });

  const turns = harness.channel.requestsFor('turn/start');
  assert.equal((turns[0]?.params as Record<string, unknown>).effort, 'ultra');
  // Absent, not null: the thread keeps whatever effort it already had.
  assert.ok(!('effort' in (turns[1]?.params as Record<string, unknown>)));
});

// --- event mapping -----------------------------------------------------------

test('a real recorded turn maps to ordered Exec events', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.events.length = 0;
  await harness.adapter.send(ready.session, 'Reply with exactly the word: acknowledged.');
  harness.events.length = 0;

  for (const line of TURN) {
    const frame = JSON.parse(line) as Record<string, unknown>;
    if (frame.method !== undefined) harness.channel.replay(line);
  }

  assert.deepEqual(kinds(harness.events), [
    'turn',
    'phase_changed',
    'message_delta',
    'message_delta',
    'message_delta',
    'message_completed',
    'turn',
    'phase_changed',
  ]);
  const deltas = harness.events
    .filter((entry) => entry.event.kind === 'message_delta')
    .map((entry) => (entry.event as { text: string }).text);
  assert.equal(deltas.join(''), 'acknowledged');
  const completed = harness.events.find((entry) => entry.event.kind === 'message_completed');
  assert.equal((completed?.event as { text: string }).text, 'acknowledged');
  assertTaskLifecycleContract(harness.events, { terminalStatus: 'completed' });
});

test('Codex forwards the native cumulative thread token counter without inventing cost', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(JSON.stringify({
    method: 'thread/tokenUsage/updated',
    params: {
      threadId: THREAD_ID,
      turnId: 'turn-1',
      tokenUsage: {
        // `last` deliberately differs. The durable accounting path must use
        // the vendor's whole-thread counter, not assume `last` is this turn.
        last: {
          inputTokens: 10,
          cachedInputTokens: 2,
          cacheWriteInputTokens: 3,
          outputTokens: 4,
          reasoningOutputTokens: 5,
          totalTokens: 24,
        },
        total: {
          inputTokens: 910,
          cachedInputTokens: 220,
          cacheWriteInputTokens: 30,
          outputTokens: 145,
          reasoningOutputTokens: 120,
          totalTokens: 1_085,
        },
      },
    },
  }));

  assert.deepEqual(harness.events.map((entry) => entry.event), [{
    kind: 'usage',
    scope: 'thread',
    aggregation: 'cumulative',
    inputTokens: 910,
    cachedReadTokens: 220,
    cachedWriteTokens: 30,
    outputTokens: 145,
    reasoningOutputTokens: 120,
    totalTokens: 1_085,
  }]);
  assert.equal(
    'totalCostUsdMicros' in harness.events[0]!.event,
    false,
    'Codex token telemetry is not a USD invoice',
  );
});

test('Codex ignores a token counter for a different native thread', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(JSON.stringify({
    method: 'thread/tokenUsage/updated',
    params: {
      threadId: 'another-thread',
      turnId: 'turn-1',
      tokenUsage: {
        total: {
          inputTokens: 1,
          cachedInputTokens: 0,
          outputTokens: 1,
          reasoningOutputTokens: 0,
          totalTokens: 2,
        },
      },
    },
  }));

  assert.deepEqual(harness.events, []);
});

test('Codex V2 maps a recorded native item to one stable current-state revision', async () => {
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

  for (const line of TURN.slice(1)) {
    const frame = JSON.parse(line) as Record<string, unknown>;
    if (frame.method !== undefined) harness.channel.replay(line);
    await new Promise((resolve) => setImmediate(resolve));
  }

  const upserts = events.filter((entry) => entry.event.kind === 'item_upsert');
  assert.equal(upserts.length, 1);
  assert.deepEqual(upserts[0]?.event, {
    kind: 'item_upsert',
    canonicalKey: 'turn/turn-1/item/agent-item-1',
    nativeItemId: 'agent-item-1',
    revision: 1,
    semanticType: 'assistant.message',
    normalizedStatus: 'succeeded',
    blocks: [
      {
        contentModelVersion: 1,
        blockKey: 'text',
        ordinal: 0,
        revision: 1,
        semanticType: 'assistant.text',
        mediaType: 'text/plain',
        complete: true,
        storage: { kind: 'inline_text', text: 'acknowledged' },
      },
    ],
  });

  events.length = 0;
  harness.channel.replay(JSON.stringify({
    method: 'item/completed',
    params: {
      threadId: THREAD_ID,
      turnId: 'turn-1',
      item: {
        id: 'command-1',
        type: 'commandExecution',
        command: ['npm', 'test'],
        aggregatedOutput: '307 passed',
        exitCode: 0,
        status: 'completed',
      },
    },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  const commandEntry = events.find((entry) => entry.event.kind === 'item_upsert');
  assert(commandEntry, 'expected a command item upsert event');
  const command = commandEntry.event;
  if (command.kind !== 'item_upsert') throw new Error('expected a command item upsert');
  assert.deepEqual(command.blocks.map((block) => block.storage), [
    { kind: 'inline_json', value: ['npm', 'test'] },
    { kind: 'inline_text', text: '307 passed' },
    { kind: 'inline_json', value: { exitCode: 0 } },
  ]);
});

test('Codex command completion keeps block identities stable after real started shape', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  await harness.adapter.create({
    sessionId: 'command-block-identity',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  events.length = 0;

  const base = {
    threadId: THREAD_ID,
    turnId: 'turn-1',
  };
  harness.channel.replay(JSON.stringify({
    method: 'item/started',
    params: {
      ...base,
      item: {
        id: 'command-1',
        type: 'commandExecution',
        command: '/bin/zsh -lc "sed -n \'1,80p\' package.json"',
        status: 'inProgress',
        exitCode: null,
      },
    },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  harness.channel.replay(JSON.stringify({
    method: 'item/completed',
    params: {
      ...base,
      item: {
        id: 'command-1',
        type: 'commandExecution',
        command: '/bin/zsh -lc "sed -n \'1,80p\' package.json"',
        status: 'completed',
        aggregatedOutput: '{"name":"auto-rpa"}',
        exitCode: 0,
      },
    },
  }));
  await new Promise((resolve) => setImmediate(resolve));

  const upserts = events
    .map((entry) => entry.event)
    .filter((event) => event.kind === 'item_upsert');
  assert.equal(upserts.length, 2);
  const started = upserts[0];
  const completed = upserts[1];
  if (started?.kind !== 'item_upsert' || completed?.kind !== 'item_upsert') {
    assert.fail('expected command item upserts');
  }
  assert.deepEqual(started.blocks.map(({ blockKey, ordinal }) => ({ blockKey, ordinal })), [
    { blockKey: 'input', ordinal: 0 },
  ]);
  assert.deepEqual(completed.blocks.map(({ blockKey, ordinal }) => ({ blockKey, ordinal })), [
    { blockKey: 'input', ordinal: 0 },
    { blockKey: 'output', ordinal: 4 },
    { blockKey: 'exit', ordinal: 5 },
  ]);
});

test('Codex V2 canonical keys are identical across fresh adapter instances', async () => {
  const run = async (): Promise<string[]> => {
    const events: Recorded[] = [];
    const harness = setup(undefined, recordingV2Sink(events));
    await harness.adapter.create({
      sessionId: 'identity-check',
      bindingGeneration: 1,
      threadId: 'thread-1',
      worktreePath: WORKTREE,
      transcriptProtocol: 'v2',
    });
    events.length = 0;
    for (const line of TURN.slice(1)) {
      harness.channel.replay(line);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return events.flatMap((entry) => entry.event.kind === 'item_upsert'
      ? [entry.event.canonicalKey]
      : []);
  };

  assert.deepEqual(await run(), await run());
});

/**
 * The ledger deduplicates on event id. Two identical deltas in one turn must not
 * collapse, or the assistant message silently loses text.
 */
test('every event id is unique, including repeated identical deltas', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.events.length = 0;

  const delta = JSON.stringify({
    method: 'item/agentMessage/delta',
    params: { threadId: THREAD_ID, turnId: 'turn-1', itemId: 'agent-item-1', delta: 'ha' },
  });
  harness.channel.replay(delta);
  harness.channel.replay(delta);
  harness.channel.replay(delta);

  const ids = harness.events.map((entry) => entry.eventId);
  assert.equal(new Set(ids).size, 3, `ids collided: ${ids.join(', ')}`);
  assert.ok(
    ids.every((id) => id.startsWith(`${ready.session.sessionId}:`)),
    'an event id must be namespaced by its conversation',
  );
});

test('a user message item produces no event because the ledger already has it', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(
    JSON.stringify({
      method: 'item/completed',
      params: {
        threadId: THREAD_ID,
        turnId: 'turn-1',
        item: { type: 'userMessage', id: 'user-item-1' },
      },
    }),
  );

  assert.deepEqual(harness.events, [], "Exec must not echo the user's own message back");
});

test('a completed agent message with content block array is preserved and emitted', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(
    JSON.stringify({
      method: 'item/completed',
      params: {
        threadId: THREAD_ID,
        turnId: 'turn-1',
        item: {
          type: 'agentMessage',
          id: 'agent-msg-content-1',
          content: [{ type: 'text', text: 'response from structured content block' }],
        },
      },
    }),
  );

  assert.equal(harness.events.length, 1);
  const event = harness.events[0]?.event as { kind: string; text: string };
  assert.equal(event.kind, 'message_completed');
  assert.equal(event.text, 'response from structured content block');
});

test("reasoning is not surfaced as work performed", async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(
    JSON.stringify({
      method: 'item/completed',
      params: {
        threadId: THREAD_ID,
        turnId: 'turn-1',
        item: { type: 'reasoning', id: 'r1', text: 'thinking privately' },
      },
    }),
  );

  assert.deepEqual(harness.events, []);
});

test('tool activity is labelled in Codex own vocabulary', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  for (const item of [
    { type: 'commandExecution', id: 'c1', command: ['npm', 'test'], status: 'completed', exitCode: 0 },
    { type: 'commandExecution', id: 'c2', command: 'npm run lint', status: 'failed', exitCode: 1 },
    { type: 'fileChange', id: 'f1', status: 'completed', changes: { 'a.ts': 1, 'b.ts': 1 } },
    { type: 'mcpToolCall', id: 'm1', tool: 'read_wiki', server: 'deepwiki', status: 'completed' },
    { type: 'webSearch', id: 'w1', query: 'sqlite wal checkpoint', status: 'completed' },
  ]) {
    harness.channel.replay(
      JSON.stringify({
        method: 'item/completed',
        params: { threadId: THREAD_ID, turnId: 'turn-1', item },
      }),
    );
  }

  const activities = harness.events.map((entry) => entry.event as { label: string; status: string; detail?: string });
  assert.deepEqual(
    activities.map((activity) => activity.label),
    ['Ran npm test', 'Ran npm run lint', 'Edited files', 'Called read_wiki', 'Searched the web'],
  );
  assert.equal(activities[1]?.status, 'failed');
  assert.equal(activities[1]?.detail, 'exit 1');
  assert.equal(activities[2]?.detail, '2 files');
  assert.equal(activities[3]?.detail, 'via deepwiki');
});

/** A newer Codex adding an item type must not produce a silent gap. */
test('an unknown item type is named plainly rather than dropped', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(
    JSON.stringify({
      method: 'item/completed',
      params: {
        threadId: THREAD_ID,
        turnId: 'turn-1',
        item: { type: 'quantumEntanglement', id: 'q1', status: 'completed' },
      },
    }),
  );

  assert.equal(harness.events.length, 1);
  assert(harness.events[0]);
  assert.equal((harness.events[0].event as { label: string }).label, 'Performed quantum entanglement');
});

test('routine unmapped notifications stay out of the transcript', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(JSON.stringify({ method: 'account/rateLimits/updated', params: {} }));
  harness.channel.replay(JSON.stringify({ method: 'thread/status/changed', params: {} }));

  // These are ordinary control-plane notifications. They must not each become a
  // red "unsupported update" fault in the user's transcript.
  assert.deepEqual(harness.events.map(({ event, runtime }) => ({ event, runtime })), []);
});

test("a Codex error notification keeps Codex own words", async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(
    JSON.stringify({ method: 'error', params: { message: 'Your usage limit was reached.' } }),
  );

  assert(harness.events[0]);
  const failure = harness.events[0].event as { failure: { message: string; retryable: boolean } };
  assert.equal(failure.failure.message, 'Your usage limit was reached.');
  assert.equal(failure.failure.retryable, true);
});

// --- approvals ---------------------------------------------------------------

test('a blocking approval request becomes an approval card', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(
    JSON.stringify({
      id: 42,
      method: 'item/commandExecution/requestApproval',
      params: { command: ['rm', '-rf', 'build'], cwd: WORKTREE },
    }),
  );

  assert(harness.events[0]);
  const event = harness.events[0].event as {
    kind: string;
    nativeRequestId: string;
    title: string;
    summary: string;
    options: Array<{ id: string; allows: boolean }>;
  };
  assert.equal(event.kind, 'approval_request');
  assert.equal(event.title, 'Run this command?');
  assert.equal(event.summary, 'rm -rf build');
  assert.deepEqual(
    event.options.map((option) => [option.id, option.allows]),
    [['allow_once', true], ['deny', false]],
  );
});

/**
 * Live incident: a delegated Codex worker asked to apply a patch and sat there for three minutes
 * while the swarm showed it as "working". An approval is a person's decision, so the conversation
 * must read as waiting for one, and as working again once the last one is answered.
 */
test('a pending approval marks the conversation as waiting, and answering it resumes work', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.events.length = 0;

  harness.channel.replay(
    JSON.stringify({ id: 7, method: 'item/fileChange/requestApproval', params: {} }),
  );
  assert.deepEqual(kinds(harness.events), ['approval_request', 'phase_changed']);
  assert.equal((harness.events[1]?.event as { phase: string }).phase, 'waiting');

  await harness.adapter.respond(ready.session, approvalIdOf(harness.events), { decision: 'accept' });
  const last = harness.events.at(-1)?.event as { kind: string; phase: string };
  assert.deepEqual([last.kind, last.phase], ['phase_changed', 'working']);
});

test('the conversation keeps waiting until every pending approval is answered', async () => {
  const harness = setup();
  const ready = await open(harness);
  for (const id of [1, 2]) {
    harness.channel.replay(JSON.stringify({ id, method: 'item/commandExecution/requestApproval', params: { command: 'ls' } }));
  }
  const approvals = harness.events
    .filter((entry) => entry.event.kind === 'approval_request')
    .map((entry) => (entry.event as { nativeRequestId: string }).nativeRequestId);
  harness.events.length = 0;

  await harness.adapter.respond(ready.session, approvals[0]!, { decision: 'accept' });
  assert.deepEqual(kinds(harness.events), [], 'one approval is still pending');
  await harness.adapter.respond(ready.session, approvals[1]!, { decision: 'accept' });
  assert.deepEqual(kinds(harness.events), ['phase_changed']);
});

/**
 * Live incident: Exec restarted Codex for the same conversation, and the new
 * process numbered its first approval `0` again. The ledger keeps event ids for
 * the whole conversation, so the second card was dropped as a replay and Codex
 * waited forever for an answer the user was never asked for.
 */
test('an approval from a restarted Codex process gets a fresh identity', async () => {
  const approvalAfterOpen = async () => {
    const harness = setup();
    await open(harness);
    harness.events.length = 0;
    harness.channel.replay(
      JSON.stringify({ id: 0, method: 'item/commandExecution/requestApproval', params: { command: 'ls' } }),
    );
    const recorded = harness.events[0];
    assert(recorded);
    return { eventId: recorded.eventId, nativeRequestId: (recorded.event as { nativeRequestId: string }).nativeRequestId };
  };

  const first = await approvalAfterOpen();
  const second = await approvalAfterOpen();

  assert.notEqual(second.eventId, first.eventId, 'the ledger must not drop the second card as a replay');
  assert.notEqual(second.nativeRequestId, first.nativeRequestId, 'the recorded answer must not collide either');
});

test('an approved decision is sent back on the blocking request id', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.channel.replay(
    JSON.stringify({
      id: 42,
      method: 'item/commandExecution/requestApproval',
      params: { command: 'npm test' },
    }),
  );

  await harness.adapter.respond(ready.session, approvalIdOf(harness.events), { decision: 'accept' });

  const reply = harness.channel.sent.at(-1) as { id: number; result: { decision: string } };
  assert.equal(reply.id, 42);
  assert.deepEqual(reply.result, { decision: 'accept' });
});

/**
 * Anything that is not an explicit allow must never widen access.
 *
 * The denial is `decline`, not `cancel`: the user refused one action, and the
 * agent should keep working on the task rather than have its turn interrupted.
 */
test('a malformed or absent decision is treated as a denial', async () => {
  for (const response of [{}, { decision: 'maybe' }, { allow: false }, { decision: null }]) {
    const harness = setup();
    const ready = await open(harness);
    harness.channel.replay(
      JSON.stringify({ id: 7, method: 'item/fileChange/requestApproval', params: {} }),
    );

    await harness.adapter.respond(ready.session, approvalIdOf(harness.events), response as Record<string, unknown>);

    const reply = harness.channel.sent.at(-1) as { result: { decision: string } };
    assert.equal(reply.result.decision, 'decline', `${JSON.stringify(response)} must not allow`);
  }
});

test('answering the same approval twice is ignored rather than replied to twice', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.channel.replay(
    JSON.stringify({ id: 7, method: 'item/fileChange/requestApproval', params: {} }),
  );
  const approvalId = approvalIdOf(harness.events);
  await harness.adapter.respond(ready.session, approvalId, { decision: 'accept' });
  const afterFirst = harness.channel.sent.length;

  await harness.adapter.respond(ready.session, approvalId, { decision: 'accept' });

  assert.equal(harness.channel.sent.length, afterFirst, 'a duplicate answer must not be resent');
});

/**
 * A request Exec cannot honour must still be answered, or Codex blocks forever
 * and the user sees a task that never finishes.
 */
test('an unsupported server request is declined rather than left hanging', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(
    JSON.stringify({ id: 9, method: 'item/tool/requestUserInput', params: {} }),
  );

  const reply = harness.channel.sent.at(-1) as { id: number; error: { code: number } };
  assert.equal(reply.id, 9);
  assert.equal(reply.error.code, -32_601);
  // Declining is the load-bearing behavior; the unmapped request must not also
  // surface a transcript fault.
  assert.deepEqual(harness.events, []);
});

/** Closing while Codex waits must unblock it, not orphan a waiting process. */
test('closing a session denies every approval Codex is still blocked on', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.channel.replay(
    JSON.stringify({ id: 11, method: 'item/commandExecution/requestApproval', params: {} }),
  );
  harness.channel.replay(
    JSON.stringify({ id: 12, method: 'item/fileChange/requestApproval', params: {} }),
  );

  await harness.adapter.close(ready.session);

  // `cancel`, not `decline`: the turn is going away with the session, so there is
  // nothing left for the agent to continue.
  const denials = harness.channel.sent.filter(
    (frame) => (frame.result as { decision?: string } | undefined)?.decision === 'cancel',
  );
  assert.equal(denials.length, 2, 'every blocked request must be released');
});

// --- native sub-agent / unknown tool call rendering --------------------------

/**
 * The live drop: a `spawnAgent` call arrived as a vendor item type Exec did not
 * know (`collabAgentToolCall`), so only its bare identity survived and its task
 * and result were thrown away. An unknown tool call must forward whatever the
 * vendor carried, so a sub-agent's input and output are visible rather than a
 * lone spinner. We do not name vendor keys - we keep everything unrecognized.
 */
test('an unknown tool call surfaces its arguments as input and its result as output', () => {
  const item = {
    id: 'item-spawn-1',
    type: 'collabAgentToolCall',
    tool: 'spawnAgent',
    server: null,
    status: 'completed',
    input: { task: 'check the UI' },
    result: 'the UI renders workers inline',
    somethingNew: { unforeseen: true },
  } as unknown as CodexThreadItem;

  const blocks = codexItemBlocks(item, 1, true).flatMap((prepared) => (prepared.block ? [prepared.block] : []));
  const bySemantic = (semantic: string) =>
    blocks.find((block) => block.semanticType === semantic)?.storage as
      | { kind: string; value?: unknown; text?: string }
      | undefined;

  assert.ok(bySemantic('tool.identity'), 'the tool identity is shown');
  assert.deepEqual(bySemantic('tool.input')?.value, { task: 'check the UI' });
  assert.equal(bySemantic('tool.output')?.text, 'the UI renders workers inline');
  // A field Exec has never seen is still forwarded, never dropped.
  assert.deepEqual(bySemantic('tool.details')?.value, { somethingNew: { unforeseen: true } });
});

/**
 * A command the person declined completes with `aggregatedOutput: null`, because it never ran.
 * Reading that as text threw inside the line handler, which closed the whole Codex session, so a
 * single "Don't allow" ended the task instead of letting the agent carry on.
 */
test('a declined command, which has no output, is projected without throwing', () => {
  const item = {
    id: 'cmd-declined',
    type: 'commandExecution',
    command: 'printf x > ~/x',
    status: 'declined',
    aggregatedOutput: null,
    exitCode: null,
  } as unknown as CodexThreadItem;

  const blocks = codexItemBlocks(item, 1, true).flatMap((prepared) => (prepared.block ? [prepared.block] : []));
  assert.ok(blocks.some((block) => block.semanticType === 'tool.input.command'), 'the command is still shown');
  assert.equal(
    blocks.find((block) => block.semanticType === 'tool.output'),
    undefined,
    'there is no output block for output that does not exist',
  );
});

/** A known item type (a plain command) never grows a speculative details block. */
test('a known command item is not given an extra details block', () => {
  const item = {
    id: 'cmd-1',
    type: 'commandExecution',
    command: 'ls',
    status: 'completed',
    aggregatedOutput: 'a.ts\nb.ts',
    exitCode: 0,
  } as unknown as CodexThreadItem;

  const blocks = codexItemBlocks(item, 1, true).flatMap((prepared) => (prepared.block ? [prepared.block] : []));
  assert.equal(
    blocks.find((block) => block.semanticType === 'tool.details'),
    undefined,
    'known items carry no unrecognized payload',
  );
});

// --- interrupt and teardown --------------------------------------------------

test('interrupt targets the turn Codex said it started', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.channel.replay(
    JSON.stringify({
      method: 'turn/started',
      params: { threadId: THREAD_ID, turn: { id: 'turn-live' } },
    }),
  );

  await harness.adapter.interrupt(ready.session);

  const interrupt = harness.channel.requestsFor('turn/interrupt')[0];
  assert(interrupt, 'turn/interrupt request must be sent');
  assert.deepEqual(interrupt.params, { threadId: THREAD_ID, turnId: 'turn-live' });
});

/** The user asked for the work to stop, and nothing is running. That is success. */
test('interrupt with nothing running succeeds quietly', async () => {
  const harness = setup();
  const ready = await open(harness);
  const before = harness.channel.sent.length;

  await harness.adapter.interrupt(ready.session);

  assert.equal(harness.channel.sent.length, before, 'no turn means nothing to interrupt');
});

/**
 * A transport timeout is not proof that Codex stopped. Keep the native target
 * until Codex confirms a terminal outcome, otherwise a late completion races a
 * newly admitted turn and can be written to the wrong transcript.
 */
test('an interrupt timeout retains the native turn until its confirmed terminal arrives', async (t: TestContext) => {
  const harness = setup();
  const ready = await open(harness);
  await harness.adapter.send(ready.session, 'delegate carefully', { execTurnId: 'exec-parent-turn' });
  harness.channel.replay(
    JSON.stringify({
      method: 'turn/started',
      params: { threadId: THREAD_ID, turn: { id: 'turn-1' } },
    }),
  );
  const before = harness.events.length;
  harness.channel.autoReply = false; // the vendor never answers turn/interrupt

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = harness.adapter.interrupt(ready.session);
  t.mock.timers.tick(CODEX_INTERRUPT_DEADLINE_MS + 1);

  await assert.rejects(
    pending,
    (error: unknown) => error instanceof AdapterError && error.code === 'timeout',
    'the Host must decide how to recover an unacknowledged cancellation',
  );

  const timedOutTerminal = harness.events.slice(before).find(
    (entry) => entry.event.kind === 'turn'
  );
  assert.equal(timedOutTerminal, undefined, 'vendor silence is not a terminal result');

  // Retaining the target is observable: a retry still targets the same native
  // turn instead of silently becoming a no-op or targeting a future turn.
  harness.channel.autoReply = true;
  await harness.adapter.interrupt(ready.session);
  const retries = harness.channel.requestsFor('turn/interrupt');
  assert.deepEqual(retries.map((request) => request.params), [
    { threadId: THREAD_ID, turnId: 'turn-1' },
    { threadId: THREAD_ID, turnId: 'turn-1' },
  ]);

  harness.channel.replay(JSON.stringify({
    method: 'turn/completed',
    params: { threadId: THREAD_ID, turn: { id: 'turn-1', status: 'interrupted' } },
  }));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    harness.events.slice(before).filter((entry) => entry.event.kind === 'turn').map((entry) => entry.event),
    [{ kind: 'turn', nativeTurnId: 'turn-1', status: 'interrupted' }],
    'only a confirmed vendor terminal may settle the turn',
  );
});

/**
 * Observed against codex-cli 0.145.0: the turn finished between the user pressing
 * stop and the interrupt landing, and Codex answered `no active turn to
 * interrupt`. Reporting that as a failure tells the user their stop did not work
 * when the work is, in fact, stopped.
 */
test('an interrupt Codex refuses because the turn already ended is not an error', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.channel.replay(
    JSON.stringify({ method: 'turn/started', params: { threadId: THREAD_ID, turn: { id: 't1' } } }),
  );
  harness.channel.failMethods.set('turn/interrupt', {
    code: -32_603,
    message: 'no active turn to interrupt',
  });

  await harness.adapter.interrupt(ready.session);

  // And the target is cleared, so a second stop does not re-ask.
  const before = harness.channel.sent.length;
  await harness.adapter.interrupt(ready.session);
  assert.equal(harness.channel.sent.length, before);
});

/**
 * Regression for the live stranded-turn shape: after handing work to a child,
 * Codex can report the parent turn already idle when Exec sends its stop. The
 * app-server has no `turn/aborted` notification. The adapter must not invent
 * one: the Host retains ownership until a confirmed terminal or process exit.
 */
test('a child-handoff idle interrupt leaves settlement to the Host', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'child-handoff-abort',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  harness.channel.replay(JSON.stringify({
    method: 'turn/started',
    params: { threadId: THREAD_ID, turn: { id: 'turn-parent' } },
  }));
  // This is deliberately not interpreted as a parent terminal. WP5 owns child
  // task projection, but it must not leave the parent without an abort outcome.
  harness.channel.replay(JSON.stringify({
    method: 'subAgentActivity',
    params: { threadId: THREAD_ID, turnId: 'turn-parent', status: 'idle' },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  events.length = 0;
  harness.channel.failMethods.set('turn/interrupt', {
    code: -32_603,
    message: 'no active turn to interrupt',
  });

  await harness.adapter.interrupt(ready.session);

  assert.deepEqual(events, [], 'a vendor acknowledgement alone is not a durable terminal fact');
});

/** Losing the connection is different: the session is gone and the UI must know. */
test('an interrupt that fails because the process died does propagate', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.channel.replay(
    JSON.stringify({ method: 'turn/started', params: { threadId: THREAD_ID, turn: { id: 't1' } } }),
  );
  harness.channel.autoReply = false;
  harness.channel.exit('the agent process stopped (SIGKILL)');

  await assert.rejects(() => harness.adapter.interrupt(ready.session), /no longer connected/);
});

test('a completed turn clears the interrupt target', async () => {
  const harness = setup();
  const ready = await open(harness);
  harness.channel.replay(
    JSON.stringify({ method: 'turn/started', params: { threadId: THREAD_ID, turn: { id: 't9' } } }),
  );
  harness.channel.replay(
    JSON.stringify({
      method: 'turn/completed',
      params: { threadId: THREAD_ID, turn: { id: 't9', status: 'completed' } },
    }),
  );
  const before = harness.channel.sent.length;

  await harness.adapter.interrupt(ready.session);

  assert.equal(harness.channel.sent.length, before);
});

/**
 * A thread that was never registered by a root-scoped child signal is neither
 * parent nor child traffic. Letting it reach the parent handlers can overwrite
 * the only native turn id used for interruption.
 */
test('an unregistered foreign thread cannot mutate or settle the root turn', async () => {
  const harness = setup();
  const ready = await open(harness);
  await harness.adapter.send(ready.session, 'keep ownership', { execTurnId: 'exec-parent-turn' });
  harness.channel.replay(JSON.stringify({
    method: 'turn/started',
    params: { threadId: THREAD_ID, turn: { id: 'turn-1' } },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  harness.events.length = 0;

  harness.channel.replay(JSON.stringify({
    method: 'turn/started',
    params: { threadId: 'foreign-thread', turn: { id: 'foreign-turn' } },
  }));
  harness.channel.replay(JSON.stringify({
    method: 'turn/completed',
    params: { threadId: 'foreign-thread', turn: { id: 'foreign-turn', status: 'completed' } },
  }));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(harness.events, [], 'foreign lifecycle frames must be quarantined');

  await harness.adapter.interrupt(ready.session);
  assert.deepEqual(
    harness.channel.requestsFor('turn/interrupt').at(-1)?.params,
    { threadId: THREAD_ID, turnId: 'turn-1' },
    'the root keeps its own native interruption target',
  );
});

test('a root terminal without a matching root start is quarantined', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.replay(JSON.stringify({
    method: 'turn/completed',
    params: { threadId: THREAD_ID, turn: { id: 'late-turn', status: 'completed' } },
  }));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    harness.events,
    [],
    'a delayed terminal must not settle a future Exec turn before its own native start is known',
  );
});

/**
 * Codex can report `turn/started` both through the start response and a
 * notification. The exact duplicate is harmless, but another native id for the
 * same active root turn is not evidence of a second root turn.
 */
test('a duplicate root start is ignored and a mismatched native turn is quarantined', async () => {
  const harness = setup();
  const ready = await open(harness);
  await harness.adapter.send(ready.session, 'keep one root turn', { execTurnId: 'exec-parent-turn' });
  harness.channel.replay(JSON.stringify({
    method: 'turn/started',
    params: { threadId: THREAD_ID, turn: { id: 'turn-1' } },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  harness.events.length = 0;

  harness.channel.replay(JSON.stringify({
    method: 'turn/started',
    params: { threadId: THREAD_ID, turn: { id: 'turn-1' } },
  }));
  harness.channel.replay(JSON.stringify({
    method: 'turn/started',
    params: { threadId: THREAD_ID, turn: { id: 'unexpected-native-turn' } },
  }));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(harness.events, [], 'duplicate and mismatched starts must not create root events');

  await harness.adapter.interrupt(ready.session);
  assert.deepEqual(
    harness.channel.requestsFor('turn/interrupt').at(-1)?.params,
    { threadId: THREAD_ID, turnId: 'turn-1' },
    'a mismatched start must not replace the active native turn',
  );
});

test('turn status maps onto the ledger terminal states', async () => {
  for (const [codexStatus, expected, runtimeType] of [
    ['completed', 'completed', 'turn.completed'],
    ['interrupted', 'interrupted', 'turn.aborted'],
    ['failed', 'failed', 'turn.aborted'],
    ['cancelled', 'cancelled', 'turn.aborted'],
  ] as const) {
    const harness = setup();
    await open(harness);
    harness.channel.replay(JSON.stringify({
      method: 'turn/started',
      params: { threadId: THREAD_ID, turn: { id: 't1' } },
    }));
    harness.events.length = 0;

    harness.channel.replay(
      JSON.stringify({
        method: 'turn/completed',
        params: { threadId: THREAD_ID, turn: { id: 't1', status: codexStatus } },
      }),
    );

    const turnEvent = harness.events.find((entry) => entry.event.kind === 'turn');
    assert.equal((turnEvent?.event as { status: string }).status, expected);
    assert.equal(turnEvent?.runtime?.type, runtimeType);
  }
});

test('sub-agent lifecycle is task-scoped and never consumes root traffic', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'sub-agent-lifecycle',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  await harness.adapter.send(ready.session, 'delegate', { execTurnId: 'exec-parent-turn' });
  events.length = 0;

  // The root reports this activity too. It must not become its own child and
  // swallow the parent terminal that follows.
  harness.channel.replay(JSON.stringify({
    method: 'item/started',
    params: {
      threadId: THREAD_ID,
      turnId: 'turn-1',
      item: {
        id: 'root-activity',
        type: 'subAgentActivity',
        agentThreadId: THREAD_ID,
        agentPath: '/root',
      },
    },
  }));

  for (const [role, childThreadId] of [
    ['Planner', 'child-planner'],
    ['Implementer', 'child-implementer'],
    ['Reviewer', 'child-reviewer'],
  ] as const) {
    harness.channel.replay(JSON.stringify({
      method: 'thread/started',
      params: {
        thread: {
          id: childThreadId,
          source: {
            subAgent: {
              thread_spawn: {
                agent_nickname: role,
                agent_role: role,
                parent_thread_id: THREAD_ID,
              },
            },
          },
        },
      },
    }));
    harness.channel.replay(JSON.stringify({
      method: 'turn/started',
      params: { threadId: childThreadId, turn: { id: `${childThreadId}-turn` } },
    }));
    harness.channel.replay(JSON.stringify({
      method: 'item/started',
      params: {
        threadId: childThreadId,
        turnId: `${childThreadId}-turn`,
        item: { id: `${childThreadId}-item`, type: 'commandExecution' },
      },
    }));
    harness.channel.replay(JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: childThreadId,
        turn: { id: `${childThreadId}-turn`, status: 'completed' },
      },
    }));
    harness.channel.replay(JSON.stringify({
      method: 'thread/closed',
      params: { threadId: childThreadId },
    }));
    harness.channel.replay(JSON.stringify({
      method: 'turn/started',
      params: { threadId: childThreadId, turn: { id: `${childThreadId}-late-turn` } },
    }));
  }

  harness.channel.replay(JSON.stringify({
    method: 'turn/completed',
    params: { threadId: THREAD_ID, turn: { id: 'turn-1', status: 'completed' } },
  }));
  await new Promise((resolve) => setImmediate(resolve));

  const tasks = events.filter((entry) => entry.runtime?.type.startsWith('task.'));
  assert.deepEqual(
    tasks.map((entry) => entry.runtime?.type),
    [
      'task.started', 'task.updated', 'task.progress', 'task.updated', 'task.completed',
      'task.started', 'task.updated', 'task.progress', 'task.updated', 'task.completed',
      'task.started', 'task.updated', 'task.progress', 'task.updated', 'task.completed',
    ],
    'every child lifecycle transition must be emitted as a task event',
  );
  assert.deepEqual(
    tasks.filter((entry) => entry.runtime?.type === 'task.started').map((entry) => entry.runtime?.payload),
    [
      { taskId: 'child-planner', spawnTurnId: 'exec-parent-turn', taskLabel: 'Planner', taskRole: 'Planner', taskStatus: 'working' },
      { taskId: 'child-implementer', spawnTurnId: 'exec-parent-turn', taskLabel: 'Implementer', taskRole: 'Implementer', taskStatus: 'working' },
      { taskId: 'child-reviewer', spawnTurnId: 'exec-parent-turn', taskLabel: 'Reviewer', taskRole: 'Reviewer', taskStatus: 'working' },
    ],
  );
  assert.equal(
    events.filter((entry) => entry.event.kind === 'message_delta' || entry.event.kind === 'message_completed').length,
    0,
    'child output must never become parent transcript content',
  );
  assert.equal(
    events.filter((entry) => entry.event.kind === 'turn').length,
    1,
    'root activity and late child frames must not create parent turns',
  );
});

test('an unanchored child never receives a later parent turn id', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'unanchored-sub-agent',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
  });
  events.length = 0;

  harness.channel.replay(JSON.stringify({
    method: 'thread/started',
    params: {
      thread: {
        id: 'child-before-parent',
        source: { subAgent: { thread_spawn: { agent_nickname: 'Planner' } } },
      },
    },
  }));
  await new Promise((resolve) => setImmediate(resolve));

  await harness.adapter.send(ready.session, 'start the parent', { execTurnId: 'exec-parent-turn' });
  harness.channel.replay(JSON.stringify({
    method: 'turn/started',
    params: { threadId: 'child-before-parent', turn: { id: 'child-turn' } },
  }));
  harness.channel.replay(JSON.stringify({
    method: 'thread/closed',
    params: { threadId: 'child-before-parent' },
  }));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    events.filter((entry) => entry.runtime?.type.startsWith('task.')),
    [],
    'a task without the original spawn turn must stay off the durable task projection',
  );
});

/**
 * Without a terminal phase the UI keeps a conversation looking busy forever after
 * its agent died.
 */
test('an unexpected process exit reports a failure and a terminal phase', async () => {
  const harness = setup();
  await open(harness);
  harness.events.length = 0;

  harness.channel.exit('the agent process stopped (SIGKILL)');

  assert.deepEqual(kinds(harness.events), ['error', 'phase_changed']);
  assert(harness.events[0] && harness.events[1]);
  const failure = harness.events[0].event as { failure: { message: string; retryable: boolean } };
  assert.match(failure.failure.message, /Codex stopped unexpectedly/);
  assert.equal(failure.failure.retryable, true);
  assert.equal((harness.events[1].event as { phase: string }).phase, 'failed');
});

/**
 * Regression for the stuck-at-`working` conversation: a process that dies mid-turn
 * must settle its turn, not just its phase. A phase change alone never closes the
 * host's turn lifecycle, so the ledger would keep the turn open forever.
 */
test('an unexpected process exit while a turn is active settles the turn as failed before the phase', async () => {
  const harness = setup();
  const ready = await open(harness);
  await harness.adapter.send(ready.session, 'do the thing');
  harness.events.length = 0;

  harness.channel.exit('the agent process stopped (SIGKILL)');

  assert.deepEqual(
    kinds(harness.events),
    ['turn', 'error', 'phase_changed'],
    'the turn terminal must precede the phase so the host settles before the UI goes idle',
  );
  assert(harness.events[0] && harness.events[2]);
  assert.equal((harness.events[0].event as { status: string }).status, 'failed');
  assert.equal((harness.events[2].event as { phase: string }).phase, 'failed');
});

test('close is idempotent and a closed session refuses further work', async () => {
  const harness = setup();
  const ready = await open(harness);

  await harness.adapter.close(ready.session);
  await harness.adapter.close(ready.session);

  await assert.rejects(() => harness.adapter.send(ready.session, 'hello'), /no longer connected/);
  await assert.rejects(() => harness.adapter.interrupt(ready.session), /no longer connected/);
});

test('close releases the conversation for an equivalent handle, not only the object create returned', async () => {
  const harness = setup();
  const ready = await open(harness);

  // The host and the real-binary integration test close by session id with a handle of their own.
  await harness.adapter.close({ ...ready.session });

  await assert.rejects(() => harness.adapter.send(ready.session, 'hello'), /no longer connected/);
});

test('two conversations get independent Codex processes and event streams', async () => {
  const events: Recorded[] = [];
  const channels: ReplayChannel[] = [];
  const adapter = new CodexAdapter({
    emit: (sessionId, { eventId, event }) => events.push({ sessionId, eventId, event }),
    channelFactory: () => {
      const channel = new ReplayChannel([HANDSHAKE, TURN]);
      channels.push(channel);
      return channel;
    },
  });

  const first = await adapter.create({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    bindingGeneration: 1,
  });
  const second = await adapter.create({
    sessionId: 'conversation-2',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    bindingGeneration: 1,
  });
  events.length = 0;
  assert(channels[0]);
  channels[0].replay(
    JSON.stringify({ method: 'error', params: { message: 'only the first conversation' } }),
  );

  assert.equal(channels.length, 2, 'each conversation owns its own agent process');
  assert.notEqual(first.session.sessionId, second.session.sessionId);
  assert.deepEqual(
    events.map((entry) => entry.sessionId),
    ['conversation-1'],
    'one conversation\u2019s failure must not appear in another',
  );
});

// --- detection ---------------------------------------------------------------

test('detection reports each unmet requirement with a single next action', async () => {
  const cases = [
    [{ installed: false }, 'not_installed', /Install the Codex/],
    [{ versionSupported: false, version: '0.100.0' }, 'incompatible', /Update Codex to 0\.145\.0/],
    [{ signedIn: false }, 'needs_sign_in', /Sign in to Codex/],
  ] as const;

  for (const [overrides, readiness, copy] of cases) {
    const harness = setup(overrides as Partial<CodexDetection>);
    const item = await harness.adapter.detect({});
    assert.equal(item.readiness, readiness);
    assert.match(String(item.readinessDetail), copy);
    assert.deepEqual(item.models, [], 'an unusable harness must not advertise models');
  }
});

test('a ready Codex is reported with its version and configuration targets', async () => {
  const harness = setup();

  const item = await harness.adapter.detect({});

  assert.equal(item.readiness, 'ready');
  assert.equal(item.detected, true);
  assert.equal(item.version, '0.145.0');
  assert.equal(item.tier, 'A');
  assert.equal(item.adapterVersion, CODEX_ADAPTER_VERSION);
  assert.deepEqual(
    item.configuration.map((target) => target.id),
    ['executable_path', 'sign_in', 'config_file'],
  );
  assert.ok(item.configuration.every((target) => target.satisfied));
});

/** A settings row must never render a credential. */
test('no configuration detail leaks a credential', async () => {
  const harness = setup();

  const item = await harness.adapter.detect({});

  for (const target of item.configuration) {
    const text = `${target.title} ${target.description ?? ''} ${target.detail ?? ''}`;
    assert.doesNotMatch(text, /sk-|Bearer|token|OPENAI_API_KEY/i, `leak in ${target.id}`);
  }
});

test('invoking a command is refused as unsupported, not as broken', async () => {
  const harness = setup();
  const ready = await open(harness);

  const error = await harness.adapter
    .invokeCommand(ready.session, { id: 'x', slash: '/x', title: 'X', executable: true })
    .then(
      () => assert.fail('must reject'),
      (reason: unknown) => reason as AdapterError,
    );

  assert.equal(error.code, 'unsupported_capability');
});

test('probing an unknown configuration target is refused', async () => {
  const harness = setup();

  await assert.rejects(() => harness.adapter.probeConfiguration('nope'), /not available/);
  const target = await harness.adapter.probeConfiguration('sign_in');
  assert.equal(target.satisfied, true);
});

test('native reconciliation projects completed items as durable recovered upserts', async () => {
  const events: Recorded[] = [];
  const harness = setup(undefined, recordingV2Sink(events));
  const ready = await harness.adapter.create({
    sessionId: 'conversation-1',
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: 'v2',
    bindingGeneration: 1,
  });
  const tempCodexHome = join(tmpdir(), `exec-test-codex-${Date.now()}`);
  const sessionsDir = join(tempCodexHome, 'sessions', '2026', '07', '20');
  mkdirSync(sessionsDir, { recursive: true });

  const rolloutFile = join(sessionsDir, `rollout-2026-07-20T14-09-21-${THREAD_ID}.jsonl`);
  const lines = [
    JSON.stringify({ type: 'session_meta', payload: { id: THREAD_ID } }),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        thread_id: THREAD_ID,
        turn_id: 'turn-recovery-1',
        item: {
          type: 'AgentMessage',
          id: 'item-msg-1',
          content: [{ type: 'Text', text: 'Hello recovered world' }],
        },
      },
    }),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        thread_id: THREAD_ID,
        turn_id: 'turn-recovery-1',
        item: {
          type: 'CommandExecution',
          id: 'item-cmd-1',
          command: 'ls -la',
          status: 'completed',
          aggregatedOutput: 'total 0',
          exitCode: 0,
        },
      },
    }),
  ];
  writeFileSync(rolloutFile, lines.join('\n') + '\n', 'utf8');

  const prevCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = tempCodexHome;
  (ready.session as any).turnIdMap.set('exec-turn-recovery-42', 'turn-recovery-1');
  try {
    await harness.adapter.reconcile(ready.session, 'exec-turn-recovery-42');
    const upserts = events
      .filter((e) => e.event.kind === 'item_upsert')
      .map((e) => e.event as Extract<HarnessEvent, { kind: 'item_upsert' }>);

    assert.equal(upserts.length, 2);
    assert(upserts[0] && upserts[1]);
    assert.equal(upserts[0].canonicalKey, 'turn/turn-recovery-1/item/item-msg-1');
    assert.equal(upserts[0].recovered, true);
    assert.equal(upserts[0].semanticType, 'assistant.message');

    assert.equal(upserts[1].canonicalKey, 'turn/turn-recovery-1/item/item-cmd-1');
    assert.equal(upserts[1].recovered, true);
    assert.equal(upserts[1].semanticType, 'tool.command');
  } finally {
    if (prevCodexHome !== undefined) process.env.CODEX_HOME = prevCodexHome;
    else delete process.env.CODEX_HOME;
    rmSync(tempCodexHome, { recursive: true, force: true });
  }
});

test('Codex rollout streaming retains only the target turn while reading a large history', async () => {
  const directory = join(tmpdir(), `exec-rollout-stream-${Date.now()}`);
  const rollout = join(directory, 'rollout-stream.jsonl');
  mkdirSync(directory, { recursive: true });
  const nativeSessionId = 'native-stream';
  const lines = [
    ...Array.from({ length: 2_000 }, (_, index) => JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        thread_id: nativeSessionId,
        turn_id: `old-turn-${index}`,
        item: { type: 'AgentMessage', id: `old-item-${index}`, text: 'old' },
      },
    })),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        thread_id: nativeSessionId,
        turn_id: 'target-turn',
        item: { type: 'AgentMessage', id: 'target-item', text: 'target' },
      },
    }),
  ];
  writeFileSync(rollout, `${lines.join('\n')}\n`, 'utf8');
  const seen: string[] = [];
  try {
    const turnId = await streamCodexRollout(rollout, nativeSessionId, 'target-turn', async (item) => {
      seen.push(String(item.id));
    });
    assert.equal(turnId, 'target-turn');
    assert.deepEqual(seen, ['target-item']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a private lesson writer is an ephemeral, read-only, approval-free thread', async () => {
  const harness = setup();
  await harness.adapter.create({
    sessionId: 'writer-1',
    threadId: 'memory-lesson:1',
    worktreePath: WORKTREE,
    sessionMode: 'tool_free_output',
    bindingGeneration: 1,
  });
  const start = harness.channel.requestsFor('thread/start')[0];
  const params = start?.params as Record<string, unknown>;
  assert.equal(harness.adapter.supportsToolFreeOutput, true);
  assert.equal(params.ephemeral, true);
  assert.equal(params.sandbox, 'read-only');
  assert.equal(params.approvalPolicy, 'never');
  // No Exec delegation or browser steering is given to a writer.
  assert.equal(params.developerInstructions, undefined);
});

test('an ordinary Codex thread keeps its normal sandbox and history', async () => {
  const harness = setup();
  await open(harness);
  const params = harness.channel.requestsFor('thread/start')[0]?.params as Record<string, unknown>;
  assert.equal(params.ephemeral, undefined);
  assert.equal(params.sandbox, undefined);
  assert.equal(params.approvalPolicy, undefined);
});

test('a delegated worker that may change files is confined to its worktree, not asked per edit', async () => {
  const harness = setup();
  await harness.adapter.create({
    sessionId: 'worker-1', threadId: 'thread-1', worktreePath: WORKTREE, bindingGeneration: 1,
    filePolicy: 'mutating',
  });
  const params = harness.channel.requestsFor('thread/start')[0]?.params as Record<string, unknown>;
  // Nobody watches a worker, so an edit inside its own worktree must not wait for a person. The
  // sandbox, not a guess about the paths in a patch, is what keeps the edit inside it, and a
  // request to go beyond it is still put to a person.
  assert.equal(params.sandbox, 'workspace-write');
  assert.equal(params.approvalPolicy, 'on-request');
  assert.equal(params.cwd, WORKTREE);
});

test('a delegated worker that may not change files stays read-only with no approval override', async () => {
  const harness = setup();
  await harness.adapter.create({
    sessionId: 'worker-1', threadId: 'thread-1', worktreePath: WORKTREE, bindingGeneration: 1,
    filePolicy: 'read_only',
  });
  const params = harness.channel.requestsFor('thread/start')[0]?.params as Record<string, unknown>;
  assert.equal(params.sandbox, 'read-only');
  assert.equal(params.approvalPolicy, undefined);
});

test('a private lesson writer reports a refused request, so the host discards its answer', async () => {
  const harness = setup();
  await harness.adapter.create({
    sessionId: 'writer-1',
    threadId: 'memory-lesson:1',
    worktreePath: WORKTREE,
    sessionMode: 'tool_free_output',
    bindingGeneration: 1,
  });
  harness.events.length = 0;
  harness.channel.replay(JSON.stringify({ id: 9, method: 'item/tool/requestUserInput', params: {} }));
  assert.deepEqual(harness.events.map((entry) => entry.event.kind), ['question']);
});

test('a private lesson writer launches with no Exec tools even when the daemon offers them', async () => {
  // An explicit `undefined` used to fall back to the environment default and
  // quietly re-attached the tools.
  const previous = { command: process.env.EXEC_MCP_COMMAND, socket: process.env.EXEC_MCP_SOCKET };
  process.env.EXEC_MCP_COMMAND = '/Applications/Exec.app/Contents/MacOS/exec-mcp';
  process.env.EXEC_MCP_SOCKET = '/tmp/exec-test/mcp.sock';
  try {
    const launches: Array<{ args: string[]; env: Record<string, string | undefined> }> = [];
    const spawnFn = ((_command: string, args: string[], options: { env: Record<string, string | undefined> }) => {
      launches.push({ args, env: options.env });
      throw new Error('stop after recording the launch');
    }) as unknown as SpawnFn;
    const launch = async (sessionMode?: 'tool_free_output') => {
      const adapter = new CodexAdapter({ emit: () => undefined, spawnFn });
      await adapter.create({
        sessionId: 's',
        threadId: 't',
        worktreePath: WORKTREE,
        bindingGeneration: 1,
        ...(sessionMode ? { sessionMode } : {}),
      }).catch(() => undefined);
      return launches.at(-1)!;
    };
    const writer = await launch('tool_free_output');
    assert.equal(writer.args.some((arg) => arg.includes('mcp_servers')), false);
    assert.equal(writer.env.EXEC_MCP_SOCKET, undefined);
    const chat = await launch();
    assert.equal(chat.args.some((arg) => arg.includes('mcp_servers')), true);
  } finally {
    if (previous.command === undefined) delete process.env.EXEC_MCP_COMMAND; else process.env.EXEC_MCP_COMMAND = previous.command;
    if (previous.socket === undefined) delete process.env.EXEC_MCP_SOCKET; else process.env.EXEC_MCP_SOCKET = previous.socket;
  }
});
