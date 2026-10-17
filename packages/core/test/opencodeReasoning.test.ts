/**
 * OpenCode reasoning is shown live and saved, in its place in the turn.
 *
 * Shapes from the installed opencode 1.18.34 schema: `ReasoningPart {type:'reasoning', text}` and
 * `message.part.delta {sessionID, messageID, partID, field, delta}`. A 1.18 part arrives first
 * without a delta, then streams through `message.part.delta`, which names only the part.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { AdapterEvent } from '../src/harness-host/adapter.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import { openCodeMessageId } from '../src/harness-host/packs/opencode/transcript.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';
import type { OpenCodeConnection } from '../src/harness-host/transport/opencode.js';

const NATIVE = 'opencode-native-1';
const EXEC_TURN = 'exec-turn-1';

async function openV2() {
  const events: HarnessEvent[] = [];
  let emitEvent!: (event: unknown) => void | Promise<void>;
  let messages: Array<{ info: unknown; parts: readonly unknown[] }> = [];
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  const connection = {
    health: async () => ({ healthy: true, version: '1.18.34' }),
    createSession: async () => ({ id: NATIVE }),
    getSession: async (id: string) => ({ id }),
    deleteSession: async () => undefined,
    listMessages: async () => messages,
    listCommands: async () => [],
    listModels: async () => ({ providers: [], defaultModels: {} }),
    prompt: async () => undefined,
    command: async () => undefined,
    abort: async () => undefined,
    respondPermission: async () => undefined,
    events: async (_signal: AbortSignal, callback: (event: unknown) => void | Promise<void>) => {
      emitEvent = callback;
      await done;
    },
    close: async () => { release(); },
  } as unknown as OpenCodeConnection;
  const record = (_sessionId: string | null, payload: AdapterEvent) => { events.push(payload.event); };
  const adapter = new OpenCodeAdapter({
    emit: record,
    emitV2: { emitDurable: async (sessionId, payload) => record(sessionId, payload), emitCoalesced: record,
      tryEmitTransient: (sessionId, payload) => { record(sessionId, payload); return true; } },
    detectFn: async () => ({ installed: true, version: '1.18.34', configPath: '/tmp/opencode.json', configPresent: true }),
    connectionFactory: async () => connection,
  });
  const ready = await adapter.create({
    bindingGeneration: 1, sessionId: 'conversation-1', threadId: 'thread-1', worktreePath: '/tmp/exec-worktree', transcriptProtocol: 'v2',
  });
  adapter.bound(ready.session);
  await adapter.send(ready.session, 'inspect this patch', { execTurnId: EXEC_TURN });
  const info = { id: 'assistant-1', role: 'assistant', parentID: openCodeMessageId(EXEC_TURN) };
  await emitEvent({ type: 'message.updated', properties: { info } });
  events.length = 0;
  return {
    events,
    emit: (event: unknown) => emitEvent(event),
    settle: async (parts: unknown[]) => {
      messages = [{ info, parts }];
      await emitEvent({ type: 'session.idle', properties: { sessionID: NATIVE } });
    },
    close: () => adapter.close(ready.session),
  };
}

const reasoningPart = (text: string) =>
  ({ id: 'part-r', sessionID: NATIVE, messageID: 'assistant-1', type: 'reasoning', text });
const delta = (partID: string, value: string) => ({
  type: 'message.part.delta',
  properties: { sessionID: NATIVE, messageID: 'assistant-1', partID, field: 'text', delta: value },
});

test('reasoning is reserved in place, streams through part deltas, and is saved at the end', async () => {
  const harness = await openV2();

  await harness.emit({ type: 'message.part.updated', properties: { part: reasoningPart('') } });
  await harness.emit(delta('part-r', 'Reading '));
  await harness.emit(delta('part-r', 'the patch'));
  await harness.settle([reasoningPart('Reading the patch')]);

  const reasoning = harness.events.filter((event): event is Extract<typeof event, { kind: 'reasoning_delta' | 'item_upsert' }> =>
    event.kind === 'reasoning_delta'
    || (event.kind === 'item_upsert' && event.semanticType === 'assistant.reasoning'));
  assert.deepEqual(reasoning.map((event) => event.kind === 'item_upsert'
    ? [event.revision, event.nativeItemId, event.blocks[0]?.storage ?? null]
    : [event.kind, event.itemId, event.text]), [
    [0, 'part-r', null],
    ['reasoning_delta', 'part-r', 'Reading '],
    ['reasoning_delta', 'part-r', 'the patch'],
    [1, 'part-r', { kind: 'inline_text', text: 'Reading the patch' }],
  ]);
  await harness.close();
});

test('a part delta for a part that is not reasoning is never shown as reasoning', async () => {
  const harness = await openV2();

  await harness.emit({
    type: 'message.part.updated',
    properties: { part: { id: 'part-t', sessionID: NATIVE, messageID: 'assistant-1', type: 'text' } },
  });
  await harness.emit(delta('part-t', 'Answer'));
  await harness.emit(delta('unknown-part', 'Stray'));

  assert.ok(!harness.events.some((event) => event.kind === 'reasoning_delta'));
  await harness.close();
});
