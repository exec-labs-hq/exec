/**
 * Codex reasoning is shown live and saved, apart from the answer.
 *
 * Wire shapes are from `codex app-server generate-json-schema` (codex-cli 0.162.1):
 * `item/reasoning/summaryTextDelta`, `item/reasoning/summaryPartAdded`, and the `reasoning`
 * ThreadItem with `summary` and `content` string arrays.
 */

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import type { AdapterEvent, FlowControlledAdapterEventSink } from '../src/harness-host/adapter.js';
import { CodexAdapter } from '../src/harness-host/packs/codex/index.js';
import { codexReasoningText } from '../src/harness-host/packs/codex/reasoning.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import type { JsonRpcChannel } from '../src/harness-host/transport/jsonRpc.js';

const GOLDEN = join(import.meta.dirname, 'golden/codex');
const HANDSHAKE = readFileSync(join(GOLDEN, 'handshake.ndjson'), 'utf8').trim().split('\n');
const THREAD_ID = '019fb364-8600-7862-b1ad-a44ef2f2d260';

/** Answers each request with the recorded handshake reply for its method. */
class HandshakeChannel implements JsonRpcChannel {
  private lineHandler: ((line: string) => void) | null = null;
  private readonly replies = new Map<string, unknown>();

  constructor() {
    const methods = new Map([[1, 'initialize'], [2, 'thread/start'], [3, 'model/list']]);
    for (const line of HANDSHAKE) {
      const frame = JSON.parse(line) as { id?: number; result?: unknown };
      if (typeof frame.id === 'number' && frame.result !== undefined) {
        this.replies.set(methods.get(frame.id) ?? '', frame.result);
      }
    }
  }

  write(line: string): void {
    const frame = JSON.parse(line) as { id?: number; method?: string };
    if (frame.id === undefined || frame.method === undefined) return;
    this.lineHandler?.(JSON.stringify({ id: frame.id, result: this.replies.get(frame.method) ?? {} }));
  }
  onLine(handler: (line: string) => void): void { this.lineHandler = handler; }
  onExit(): void {}
  log(): void {}
  notify(method: string, params: Record<string, unknown>): void {
    this.lineHandler?.(JSON.stringify({ method, params: { threadId: THREAD_ID, turnId: 'turn-1', ...params } }));
  }
}

async function openV2() {
  const events: HarnessEvent[] = [];
  const record = (_sessionId: string | null, payload: AdapterEvent) => { events.push(payload.event); };
  const sink: FlowControlledAdapterEventSink = {
    emitDurable: async (sessionId, payload) => record(sessionId, payload),
    emitCoalesced: record,
    tryEmitTransient: (sessionId, payload) => { record(sessionId, payload); return true; },
  };
  let channel!: HandshakeChannel;
  const adapter = new CodexAdapter({
    emit: () => undefined,
    emitV2: sink,
    channelFactory: () => (channel = new HandshakeChannel()),
    detectFn: async () => ({
      installed: true, version: '0.145.0', versionSupported: true, signedIn: true, authMode: 'chatgpt',
      codexHome: '/Users/example/.codex', configPath: '/Users/example/.codex/config.toml', configPresent: true,
    }),
  });
  await adapter.create({
    sessionId: 'conversation-1', bindingGeneration: 1, threadId: 'thread-1',
    worktreePath: '/tmp/exec-worktree', transcriptProtocol: 'v2',
  });
  events.length = 0;
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { channel, events, settle };
}

test('summary deltas stream as reasoning, with sections on their own paragraph', async () => {
  const { channel, events, settle } = await openV2();

  channel.notify('item/reasoning/summaryPartAdded', { itemId: 'rs-1', summaryIndex: 0 });
  channel.notify('item/reasoning/summaryTextDelta', { itemId: 'rs-1', summaryIndex: 0, delta: 'Reading the schema' });
  channel.notify('item/reasoning/summaryPartAdded', { itemId: 'rs-1', summaryIndex: 1 });
  channel.notify('item/reasoning/summaryTextDelta', { itemId: 'rs-1', summaryIndex: 1, delta: 'Planning the edit' });
  await settle();

  assert.deepEqual(events, [
    { kind: 'reasoning_delta', itemId: 'rs-1', text: 'Reading the schema' },
    { kind: 'reasoning_delta', itemId: 'rs-1', text: '\n\n' },
    { kind: 'reasoning_delta', itemId: 'rs-1', text: 'Planning the edit' },
  ]);
});

test('a completed reasoning item is saved once, keyed to its live deltas', async () => {
  const { channel, events, settle } = await openV2();

  channel.notify('item/completed', {
    item: { id: 'rs-1', type: 'reasoning', summary: ['Reading the schema', 'Planning the edit'], content: [] },
  });
  await settle();

  assert.deepEqual(events, [{
    kind: 'item_upsert',
    canonicalKey: 'turn/turn-1/item/rs-1',
    nativeItemId: 'rs-1',
    revision: 1,
    semanticType: 'assistant.reasoning',
    normalizedStatus: 'succeeded',
    blocks: [{
      contentModelVersion: 1, blockKey: 'reasoning', ordinal: 0, revision: 1,
      semanticType: 'assistant.reasoning', mediaType: 'text/plain', complete: true,
      storage: { kind: 'inline_text', text: 'Reading the schema\n\nPlanning the edit' },
    }],
  }]);
});

test('an empty reasoning item saves nothing', async () => {
  const { channel, events, settle } = await openV2();

  channel.notify('item/completed', { item: { id: 'rs-1', type: 'reasoning', summary: [], content: [] } });
  await settle();

  assert.deepEqual(events, []);
});

test('saved text falls back to raw reasoning only without a summary', () => {
  assert.equal(codexReasoningText({ id: 'rs', type: 'reasoning', summary: ['S'], content: ['raw'] }), 'S');
  assert.equal(codexReasoningText({ id: 'rs', type: 'reasoning', summary: [], content: ['a', 'b'] }), 'a\n\nb');
});
