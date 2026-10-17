/**
 * Claude Code thinking is shown live and saved, apart from the answer.
 *
 * Shapes: `ThinkingBlock` and `ThinkingDelta` from @anthropic-ai/sdk messages.d.ts. Claude Code
 * gives every `stream_event` a fresh uuid (bundled CLI: `uuid:Q8.randomUUID()`), and delivers one
 * `assistant` message per content block sharing the API message id (recorded session transcripts).
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import type { AdapterEvent, FlowControlledAdapterEventSink } from '../src/harness-host/adapter.js';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';

/** An SDK stream the test feeds by hand, after the init message. */
class FakeQuery {
  readonly initializationResult = async () => ({ commands: [], models: [] });
  private readonly queued: SDKMessage[] = [
    { type: 'system', subtype: 'init', session_id: 'native-1', model: 'claude-opus-4-6' } as unknown as SDKMessage,
  ];
  private readonly waiters: Array<(result: IteratorResult<SDKMessage>) => void> = [];

  constructor(input: AsyncIterable<SDKUserMessage>) {
    void (async () => { for await (const _ of input) { /* drained */ } })();
  }
  async interrupt(): Promise<void> {}
  close(): void {
    for (const resolve of this.waiters.splice(0)) resolve({ value: undefined as unknown as SDKMessage, done: true });
  }
  emit(next: Record<string, unknown>): void {
    const value = next as unknown as SDKMessage;
    const resolve = this.waiters.shift();
    if (resolve) resolve({ value, done: false });
    else this.queued.push(value);
  }
  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () => {
        const next = this.queued.shift();
        if (next) return Promise.resolve({ value: next, done: false });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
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
  let query!: FakeQuery;
  const adapter = new ClaudeCodeAdapter({
    emit: () => undefined,
    emitV2: sink,
    executablePath: '/usr/local/bin/claude',
    queryFactory: ({ prompt }) => (query = new FakeQuery(prompt as AsyncIterable<SDKUserMessage>)) as unknown as Query,
    detectFn: async () => ({
      installed: true, executablePath: '/usr/local/bin/claude', version: '2.1.220',
      configPath: '/home/example/.claude/settings.json', configPresent: true,
    }),
  });
  const ready = await adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', transcriptProtocol: 'v2',
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  await flush();
  events.length = 0;
  return { query, events, flush, close: () => adapter.close(ready.session) };
}

const stream = (event: Record<string, unknown>) => ({ type: 'stream_event', uuid: crypto.randomUUID(), event });
const assistant = (uuid: string, block: Record<string, unknown>) =>
  ({ type: 'assistant', uuid, message: { id: 'msg_1', content: [block] } });

test('thinking deltas share one id per block even though each stream event has its own uuid', async () => {
  const harness = await openV2();

  harness.query.emit(stream({ type: 'message_start', message: { id: 'msg_1' } }));
  harness.query.emit(stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Reading ' } }));
  harness.query.emit(stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'the file' } }));
  harness.query.emit(stream({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } }));
  await harness.flush();

  assert.deepEqual(harness.events, [
    { kind: 'reasoning_delta', itemId: 'msg_1:0', text: 'Reading ' },
    { kind: 'reasoning_delta', itemId: 'msg_1:0', text: 'the file' },
  ]);
  await harness.close();
});

test('a saved thinking block reuses its live id, and later blocks keep their indices', async () => {
  const harness = await openV2();

  harness.query.emit(assistant('a-1', { type: 'thinking', thinking: 'Reading the file', signature: 'sig' }));
  harness.query.emit(assistant('a-2', { type: 'text', text: 'Done' }));
  harness.query.emit(assistant('a-3', { type: 'thinking', thinking: 'Checking again', signature: 'sig' }));
  await harness.flush();

  const reasoning = harness.events.flatMap((event) =>
    event.kind === 'item_upsert' && event.semanticType === 'assistant.reasoning'
      ? [[event.nativeItemId, event.blocks[0]?.storage]]
      : []);
  assert.deepEqual(reasoning, [
    ['msg_1:0', { kind: 'inline_text', text: 'Reading the file' }],
    ['msg_1:2', { kind: 'inline_text', text: 'Checking again' }],
  ]);
  assert.ok(
    harness.events.some((event) => event.kind === 'item_upsert' && event.semanticType === 'assistant.message'),
    'the answer is still saved as the message',
  );
  await harness.close();
});

test('redacted thinking saves nothing', async () => {
  const harness = await openV2();

  harness.query.emit(assistant('a-1', { type: 'redacted_thinking', data: 'encrypted' }));
  await harness.flush();

  assert.deepEqual(harness.events, []);
  await harness.close();
});

test('a sub-agent streaming beside the agent never shifts the agent thinking ids', async () => {
  const harness = await openV2();
  const sub = { parent_tool_use_id: 'task-1' };

  harness.query.emit(stream({ type: 'message_start', message: { id: 'msg_1' } }));
  harness.query.emit({ ...stream({ type: 'message_start', message: { id: 'msg_sub' } }), ...sub });
  harness.query.emit(stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Agent' } }));
  harness.query.emit(assistant('a-1', { type: 'thinking', thinking: 'Agent', signature: 'sig' }));
  harness.query.emit({ type: 'assistant', uuid: 's-1', ...sub, message: { id: 'msg_sub', content: [{ type: 'text', text: 'Sub' }] } });
  harness.query.emit(assistant('a-2', { type: 'text', text: 'Done' }));
  harness.query.emit(assistant('a-3', { type: 'thinking', thinking: 'Again', signature: 'sig' }));
  await harness.flush();

  const ids = harness.events.flatMap((event) =>
    event.kind === 'reasoning_delta' ? [event.itemId]
      : event.kind === 'item_upsert' && event.semanticType === 'assistant.reasoning' ? [event.nativeItemId] : []);
  assert.deepEqual(ids, ['msg_1:0', 'msg_1:0', 'msg_1:2']);
  await harness.close();
});
