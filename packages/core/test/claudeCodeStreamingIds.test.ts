/** Claude Code streaming text & thinking block identity regression tests. */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';

import type { AdapterEvent, FlowControlledAdapterEventSink } from '../src/harness-host/adapter.js';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';

const WORKTREE = '/tmp/exec-worktree';

class FakeQuery {
  readonly initializationResult = async () => ({ commands: [], models: [] });
  private readonly queued: SDKMessage[];
  private readonly waiters: Array<(result: IteratorResult<SDKMessage>) => void> = [];

  constructor(input: AsyncIterable<SDKUserMessage>, nativeSessionId: string) {
    this.queued = [
      { type: 'system', subtype: 'init', session_id: nativeSessionId, model: 'claude-opus-4-6' } as unknown as SDKMessage,
    ];
    void (async () => { for await (const _ of input) { /* drained */ } })();
  }
  async interrupt(): Promise<void> {}
  close(): void {
    for (const resolve of this.waiters.splice(0)) {
      resolve({ value: undefined as unknown as SDKMessage, done: true });
    }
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

async function openSession(protocol: 'v1' | 'v2' = 'v2', sessionId = `conv-${protocol}`) {
  const events: HarnessEvent[] = [];
  const record = (_sid: string | null, payload: AdapterEvent) => { events.push(payload.event); };
  const sink: FlowControlledAdapterEventSink = {
    emitDurable: async (sid, payload) => record(sid, payload),
    emitCoalesced: record,
    tryEmitTransient: (sid, payload) => { record(sid, payload); return true; },
  };
  let query!: FakeQuery;
  const adapter = new ClaudeCodeAdapter({
    emit: protocol === 'v1' ? record : () => undefined,
    emitV2: protocol === 'v2' ? sink : undefined,
    executablePath: '/usr/local/bin/claude',
    queryFactory: ({ prompt, options }) => (
      query = new FakeQuery(prompt as AsyncIterable<SDKUserMessage>, options?.resume ?? options?.sessionId ?? 'native-1')
    ) as unknown as Query,
    detectFn: async () => ({
      installed: true, executablePath: '/usr/local/bin/claude', version: '2.1.220',
      configPath: '/home/example/.claude/settings.json', configPresent: true,
    }),
  });
  const ready = await adapter.create({
    bindingGeneration: 1, sessionId, threadId: 'thread-1', worktreePath: WORKTREE, transcriptProtocol: protocol,
  });
  await adapter.send(ready.session, 'Prompt');
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  await flush();
  events.length = 0;
  return { query, events, flush, close: () => adapter.close(ready.session) };
}

test('Claude Code text deltas share a stable message:index itemId matching the saved v2 and v1 message', async () => {
  const v2 = await openSession('v2', 'conv-text-v2');
  v2.query.emit({ type: 'stream_event', uuid: 'start-1', event: { type: 'message_start', message: { id: 'msg_1' } } });
  v2.query.emit({ type: 'stream_event', uuid: 'delta-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } } });
  v2.query.emit({ type: 'stream_event', uuid: 'delta-2', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo ' } } });
  v2.query.emit({ type: 'stream_event', uuid: 'delta-3', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'world' } } });
  v2.query.emit({ type: 'assistant', uuid: 'assistant-final', message: { id: 'msg_1', content: [{ type: 'text', text: 'Hello world' }] } });
  await v2.flush();

  const v2Deltas = v2.events.flatMap((e) => e.kind === 'message_delta' ? [[e.itemId, e.text]] : []);
  assert.deepEqual(v2Deltas, [['msg_1:0', 'Hel'], ['msg_1:0', 'lo '], ['msg_1:0', 'world']]);
  const v2Upsert = v2.events.find((e) => e.kind === 'item_upsert' && e.semanticType === 'assistant.message');
  if (v2Upsert?.kind !== 'item_upsert') assert.fail('expected assistant.message item_upsert');
  assert.equal(v2Upsert.nativeItemId, 'msg_1:0');
  assert.equal(v2Upsert.canonicalKey, 'message/msg_1:0');
  await v2.close();

  const v1 = await openSession('v1', 'conv-text-v1');
  v1.query.emit({ type: 'stream_event', uuid: 'start-1', event: { type: 'message_start', message: { id: 'msg_1' } } });
  v1.query.emit({ type: 'stream_event', uuid: 'delta-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } } });
  v1.query.emit({ type: 'stream_event', uuid: 'delta-2', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } } });
  v1.query.emit({ type: 'assistant', uuid: 'assistant-final', message: { id: 'msg_1', content: [{ type: 'text', text: 'Hello' }] } });
  await v1.flush();

  assert.deepEqual(v1.events.flatMap((e) => e.kind === 'message_delta' ? [e.itemId] : []), ['msg_1:0', 'msg_1:0']);
  assert.deepEqual(
    v1.events.find((e) => e.kind === 'message_completed'),
    { kind: 'message_completed', itemId: 'msg_1:0', text: 'Hello' },
  );
  await v1.close();
});

test('Claude Code interleaved thinking and text blocks keep matching message:index ids in single or per-block assistant messages', async () => {
  for (const mode of ['combined', 'per-block'] as const) {
    const h = await openSession('v2', `conv-interleaved-${mode}`);
    h.query.emit({ type: 'stream_event', uuid: 'start-2', event: { type: 'message_start', message: { id: 'msg_2' } } });
    h.query.emit({ type: 'stream_event', uuid: 'think-delta-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Planning' } } });
    h.query.emit({ type: 'stream_event', uuid: 'text-delta-1', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Answer' } } });
    if (mode === 'combined') {
      h.query.emit({
        type: 'assistant', uuid: 'assistant-combined',
        message: { id: 'msg_2', content: [{ type: 'thinking', thinking: 'Planning', signature: 'sig' }, { type: 'text', text: 'Answer' }] },
      });
    } else {
      h.query.emit({ type: 'assistant', uuid: 'assistant-think', message: { id: 'msg_2', content: [{ type: 'thinking', thinking: 'Planning', signature: 'sig' }] } });
      h.query.emit({ type: 'assistant', uuid: 'assistant-text', message: { id: 'msg_2', content: [{ type: 'text', text: 'Answer' }] } });
    }
    await h.flush();

    const reasoningDelta = h.events.find((e) => e.kind === 'reasoning_delta');
    const textDelta = h.events.find((e) => e.kind === 'message_delta');
    const reasoningUpsert = h.events.find((e) => e.kind === 'item_upsert' && e.semanticType === 'assistant.reasoning');
    const textUpsert = h.events.find((e) => e.kind === 'item_upsert' && e.semanticType === 'assistant.message');
    assert.equal(reasoningDelta?.kind === 'reasoning_delta' && reasoningDelta.itemId, 'msg_2:0', `${mode}: thinking delta`);
    assert.equal(textDelta?.kind === 'message_delta' && textDelta.itemId, 'msg_2:1', `${mode}: text delta`);
    if (reasoningUpsert?.kind !== 'item_upsert' || textUpsert?.kind !== 'item_upsert') assert.fail('expected upserts');
    assert.equal(reasoningUpsert.nativeItemId, 'msg_2:0', `${mode}: saved thinking`);
    assert.equal(textUpsert.nativeItemId, 'msg_2:1', `${mode}: saved text`);
    assert.equal(textUpsert.canonicalKey, 'message/msg_2:1', `${mode}: saved text key`);
    await h.close();
  }
});

test('Claude Code concurrent parent and subagent text streams keep independent message ids', async () => {
  const h = await openSession('v2', 'conv-subagent-text');
  h.query.emit({ type: 'stream_event', uuid: 'p-start', event: { type: 'message_start', message: { id: 'msg_parent' } } });
  h.query.emit({ type: 'stream_event', uuid: 's-start', parent_tool_use_id: 'tool-sub-1', event: { type: 'message_start', message: { id: 'msg_sub' } } });
  h.query.emit({ type: 'stream_event', uuid: 'p-delta-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Parent' } } });
  h.query.emit({ type: 'stream_event', uuid: 's-delta-1', parent_tool_use_id: 'tool-sub-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Sub' } } });
  h.query.emit({ type: 'assistant', uuid: 's-final', parent_tool_use_id: 'tool-sub-1', message: { id: 'msg_sub', content: [{ type: 'text', text: 'Sub' }] } });
  h.query.emit({ type: 'assistant', uuid: 'p-final', message: { id: 'msg_parent', content: [{ type: 'text', text: 'Parent' }] } });
  await h.flush();

  assert.deepEqual(
    h.events.flatMap((e) => e.kind === 'message_delta' ? [[e.itemId, e.text]] : []),
    [['msg_parent:0', 'Parent'], ['msg_sub:0', 'Sub']],
  );
  assert.deepEqual(
    h.events.flatMap((e) =>
      e.kind === 'item_upsert' && e.semanticType === 'assistant.message'
        ? [[e.nativeItemId, e.canonicalKey, e.parentCanonicalKey]]
        : []),
    [
      ['msg_sub:0', 'message/msg_sub:0', 'tool/tool-sub-1'],
      ['msg_parent:0', 'message/msg_parent:0', undefined],
    ],
  );
  await h.close();
});

test('Claude Code falls back to message.uuid when message_start and message.id are absent', async () => {
  const h = await openSession('v2', 'conv-fallback');
  h.query.emit({ type: 'stream_event', uuid: 'fallback-delta', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Legacy' } } });
  h.query.emit({ type: 'assistant', uuid: 'fallback-assistant', message: { content: [{ type: 'text', text: 'Legacy' }] } });
  await h.flush();

  assert.deepEqual(
    h.events.find((e) => e.kind === 'message_delta'),
    { kind: 'message_delta', itemId: 'fallback-delta', text: 'Legacy' },
  );
  const upsert = h.events.find((e) => e.kind === 'item_upsert' && e.semanticType === 'assistant.message');
  if (upsert?.kind !== 'item_upsert') assert.fail('expected fallback assistant.message upsert');
  assert.equal(upsert.nativeItemId, 'fallback-assistant');
  assert.equal(upsert.canonicalKey, 'message/fallback-assistant');
  await h.close();
});

test('Claude Code message_stop clears the active streaming messageId so a subsequent delta without message_start falls back', async () => {
  const h = await openSession('v2', 'conv-message-stop');
  h.query.emit({ type: 'stream_event', uuid: 'start-1', event: { type: 'message_start', message: { id: 'msg_1' } } });
  h.query.emit({ type: 'stream_event', uuid: 'delta-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First' } } });
  h.query.emit({ type: 'stream_event', uuid: 'stop-1', event: { type: 'message_stop' } });
  h.query.emit({ type: 'stream_event', uuid: 'orphan-delta', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Second' } } });
  await h.flush();

  assert.deepEqual(
    h.events.flatMap((e) => e.kind === 'message_delta' ? [[e.itemId, e.text]] : []),
    [['msg_1:0', 'First'], ['orphan-delta', 'Second']],
  );
  await h.close();
});
