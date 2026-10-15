/**
 * Pi streams assistant text as it is produced, or Exec shows nothing until the
 * turn ends and the conversation looks hung.
 *
 * Everything here replays a real `pi --mode rpc` recording. That is deliberate.
 * The previous Pi fixture was hand-written and described a `message_update`
 * frame carrying a `message` object; real Pi strips it, so the pack's mapping
 * returned early on every delta while the suite reported success. A recording
 * cannot lie about the shape of the protocol.
 *
 * Re-record with `scripts/capture-pi-transcript.mjs` after a Pi upgrade.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import type { AdapterEvent, FlowControlledAdapterEventSink } from '../src/harness-host/adapter.js';
import { PiAdapter } from '../src/harness-host/packs/pi/index.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import type { JsonRpcChannel } from '../src/harness-host/transport/jsonRpc.js';

const WORKTREE = '/tmp/exec-worktree';

function capture(name: string): Array<Record<string, unknown>> {
  return readFileSync(join(import.meta.dirname, 'golden/pi', name), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const STREAM = capture('stream.ndjson');
const TOOL_STREAM = capture('tool-stream.ndjson');

/** Frames Pi pushed on its own, in recorded order. Command replies are not events. */
function events(recording: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return recording.filter((frame) => frame.type !== 'response');
}

/**
 * The assistant text Pi committed, in order, one entry per assistant message.
 *
 * Derived from the recording rather than written down, so re-recording does not
 * turn an invariant into a transcription exercise. This is also the exact rule
 * the pack uses to build a stored message: text parts only, joined with nothing.
 */
function committedAssistantText(recording: Array<Record<string, unknown>>): string[] {
  const texts: string[] = [];
  for (const frame of recording) {
    if (frame.type !== 'message_end') continue;
    const message = frame.message as { role?: string; content?: unknown } | undefined;
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
    texts.push(
      message.content
        .filter((part): part is { type: 'text'; text: string } =>
          typeof part === 'object' && part !== null
          && (part as { type?: string }).type === 'text'
          && typeof (part as { text?: string }).text === 'string')
        .map((part) => part.text)
        .join(''),
    );
  }
  return texts;
}

/** The `get_state` reply Pi actually sent during the recording. */
function recordedState(recording: Array<Record<string, unknown>>): Record<string, unknown> {
  const response = recording.find(
    (frame) => frame.type === 'response' && frame.command === 'get_state',
  );
  assert.ok(response, 'the recording opens with a get_state reply');
  return response.data as Record<string, unknown>;
}

class RecordingChannel implements JsonRpcChannel {
  private lineHandler: ((line: string) => void | Promise<void>) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;

  constructor(private readonly state: Record<string, unknown>) {}

  write(line: string): void {
    const request = JSON.parse(line) as Record<string, unknown>;
    if (request.id === undefined || typeof request.type !== 'string') return;
    const data = request.type === 'get_state' ? this.state : {};
    void this.lineHandler?.(JSON.stringify({
      type: 'response',
      id: request.id,
      command: request.type,
      success: true,
      data,
    }));
  }

  onLine(handler: (line: string) => void | Promise<void>): void {
    this.lineHandler = handler;
  }

  onExit(handler: (reason: string) => void): void {
    this.exitHandler = handler;
  }

  log(): void {}

  async replay(frame: Record<string, unknown>): Promise<void> {
    await this.lineHandler?.(JSON.stringify(frame));
  }

  close(): void {
    this.exitHandler?.('recording finished');
  }
}

interface Emitted {
  eventId: string;
  event: HarnessEvent;
  deliveryClass: 'durable' | 'coalesced' | 'transient';
}

interface Replayed {
  emitted: Emitted[];
  deltas: Array<{ itemId: string; text: string }>;
  completedText: Map<string, string>;
}

/**
 * Drive one recording through the real adapter and report what Exec would show.
 *
 * `protocol` picks the transcript generation, because the two deliver a
 * completed assistant message by different events and both have to work.
 */
async function replay(
  recording: Array<Record<string, unknown>>,
  protocol: 'v1' | 'v2' = 'v2',
): Promise<Replayed> {
  const emitted: Emitted[] = [];
  let channel!: RecordingChannel;
  const record = (deliveryClass: Emitted['deliveryClass']) =>
    (_sessionId: string | null, payload: AdapterEvent): void => {
      emitted.push({ eventId: payload.eventId, event: payload.event, deliveryClass });
    };
  const sink: FlowControlledAdapterEventSink = {
    emitDurable: async (sessionId, payload) => record('durable')(sessionId, payload),
    emitCoalesced: record('coalesced'),
    tryEmitTransient: (sessionId, payload) => {
      record('transient')(sessionId, payload);
      return true;
    },
  };
  const adapter = new PiAdapter({
    emit: (sessionId, payload) => record('durable')(sessionId, payload),
    emitV2: sink,
    channelFactory: () => {
      channel = new RecordingChannel(recordedState(recording));
      return channel;
    },
    detectFn: async () => ({
      installed: true,
      version: '0.84.4',
      configPath: '/home/example/.pi/agent/settings.json',
      configPresent: true,
    }),
  });
  const ready = await adapter.create({
    sessionId: 'conversation-1',
    bindingGeneration: 1,
    threadId: 'thread-1',
    worktreePath: WORKTREE,
    transcriptProtocol: protocol,
  });
  emitted.length = 0;
  await adapter.send(ready.session, 'recorded prompt', { execTurnId: 'exec-turn-1' });
  for (const frame of events(recording)) {
    await channel.replay(frame);
    await new Promise((resolve) => setImmediate(resolve));
  }

  const deltas = emitted
    .filter((entry) => entry.event.kind === 'message_delta')
    .map((entry) => {
      const event = entry.event as Extract<HarnessEvent, { kind: 'message_delta' }>;
      return { itemId: event.itemId, text: event.text };
    });
  const completedText = new Map<string, string>();
  for (const entry of emitted) {
    if (entry.event.kind === 'message_completed') {
      completedText.set(entry.event.itemId, entry.event.text);
    }
    if (entry.event.kind === 'item_upsert' && entry.event.semanticType === 'assistant.message') {
      const block = entry.event.blocks[0]?.storage;
      if (block?.kind === 'inline_text') {
        completedText.set(entry.event.nativeItemId ?? entry.event.canonicalKey, block.text);
      }
    }
  }
  return { emitted, deltas, completedText };
}

test('Pi assistant text reaches Exec while the turn is still running', async () => {
  const { emitted, deltas } = await replay(STREAM);

  assert.ok(deltas.length > 0, 'a recorded stream that produced text must produce deltas');
  assert.equal(
    deltas.map((delta) => delta.text).join(''),
    committedAssistantText(STREAM).join(''),
    'the visible text is delivered in order and in full',
  );

  // The point of the whole exercise: text has to arrive before the turn settles,
  // not with it.
  const firstDelta = emitted.findIndex((entry) => entry.event.kind === 'message_delta');
  const terminalTurn = emitted.findIndex(
    (entry) => entry.event.kind === 'turn' && entry.event.status !== 'started',
  );
  assert.ok(firstDelta >= 0 && terminalTurn >= 0);
  assert.ok(firstDelta < terminalTurn, 'text is shown before the turn completes');
});

test('reasoning is not shown as assistant prose', async () => {
  // The recording thinks before it answers. Reasoning is not part of the
  // assistant message Pi finally commits, so showing it live would put text on
  // screen that the completed message then removes.
  const thinking = events(STREAM)
    .map((frame) => frame.assistantMessageEvent as { type?: string; delta?: string } | undefined)
    .filter((update) => update?.type === 'thinking_delta')
    .map((update) => update?.delta ?? '')
    .join('');
  assert.ok(thinking.length > 0, 'the recording exercises reasoning');

  const { deltas } = await replay(STREAM);
  const shown = deltas.map((delta) => delta.text).join('');
  assert.equal(shown, committedAssistantText(STREAM).join(''));
  assert.ok(!shown.includes(thinking), 'reasoning never reaches the assistant text lane');
});

test('live text and the stored message agree, per message and per turn', async () => {
  // Two assistant messages, one tool call between them, inside one Exec task.
  const { deltas, completedText } = await replay(TOOL_STREAM);

  const byItem = new Map<string, string>();
  for (const delta of deltas) {
    byItem.set(delta.itemId, `${byItem.get(delta.itemId) ?? ''}${delta.text}`);
  }

  const committed = committedAssistantText(TOOL_STREAM);
  assert.equal(committed.length, 2, 'the recording carries two assistant messages');
  assert.equal(byItem.size, 2, 'two assistant messages are two items, not one merged tail');
  assert.deepEqual(
    [...byItem.values()],
    committed,
    'each message shows exactly its own text',
  );
  for (const [itemId, live] of byItem) {
    assert.equal(
      completedText.get(itemId),
      live,
      `the durable item ${itemId} reconciles the live tail that carried its id`,
    );
  }
});

test('deltas are transient and completed messages are durable', async () => {
  const { emitted } = await replay(TOOL_STREAM);
  for (const entry of emitted) {
    if (entry.event.kind === 'message_delta') {
      assert.equal(entry.deliveryClass, 'transient', 'live text is transient');
    }
    if (entry.event.kind === 'item_upsert') {
      assert.equal(entry.deliveryClass, 'durable', 'stored items are durable');
    }
  }
  assert.equal(
    new Set(emitted.map((entry) => entry.eventId)).size,
    emitted.length,
    'every emitted event has its own id',
  );
});

test('the V1 transcript path streams the same text', async () => {
  const { deltas, completedText } = await replay(STREAM, 'v1');
  assert.equal(deltas.map((delta) => delta.text).join(''), committedAssistantText(STREAM).join(''));
  assert.deepEqual([...completedText.values()], committedAssistantText(STREAM));
});

test('no assistant item stays open once the task settles', async () => {
  const { emitted } = await replay(TOOL_STREAM);
  const lastDelta = emitted.map((entry) => entry.event.kind).lastIndexOf('message_delta');
  const settled = emitted.findIndex(
    (entry) => entry.event.kind === 'phase_changed' && entry.event.phase !== 'working',
  );
  assert.ok(settled > lastDelta, 'the task settles after its last visible text, never before');
});

/** The thinking Pi committed, per recorded assistant message that has any. */
function committedThinking(recording: Array<Record<string, unknown>>): string[] {
  return recording.flatMap((frame) => {
    const message = frame.type === 'message_end'
      ? frame.message as { role?: string; content?: Array<{ type?: string; thinking?: string }> }
      : undefined;
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) return [];
    return message.content.flatMap((part) => part.type === 'thinking' && part.thinking ? [part.thinking] : []);
  });
}

test('reasoning streams live and is saved under the id its live text used', async () => {
  for (const recording of [STREAM, TOOL_STREAM]) {
    const { emitted } = await replay(recording);
    const live = new Map<string, string>();
    for (const entry of emitted) {
      if (entry.event.kind !== 'reasoning_delta') continue;
      assert.equal(entry.deliveryClass, 'transient', 'live reasoning is transient');
      live.set(entry.event.itemId, `${live.get(entry.event.itemId) ?? ''}${entry.event.text}`);
    }
    const saved = new Map(emitted.flatMap((entry) =>
      entry.event.kind === 'item_upsert' && entry.event.semanticType === 'assistant.reasoning'
        ? [[entry.event.nativeItemId, entry.event.blocks[0]?.storage]]
        : []));

    const committed = committedThinking(recording);
    assert.ok(committed.length > 0, 'the recording exercises reasoning');
    assert.deepEqual([...live.values()], committed, 'live reasoning is exactly what Pi committed');
    for (const [itemId, text] of live) {
      assert.deepEqual(saved.get(itemId), { kind: 'inline_text', text: text.trim() }, `saved ${itemId}`);
    }
  }
});

test('the V1 transcript path streams reasoning but saves none', async () => {
  const { emitted } = await replay(STREAM, 'v1');
  assert.ok(emitted.some((entry) => entry.event.kind === 'reasoning_delta'));
  assert.ok(!emitted.some((entry) =>
    entry.event.kind === 'item_upsert' && entry.event.semanticType === 'assistant.reasoning'));
});
