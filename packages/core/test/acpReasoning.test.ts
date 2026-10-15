/**
 * ACP thinking (`agent_thought_chunk`, a ContentChunk in @agentclientprotocol/sdk 1.3.0) is shown
 * live and saved in turn order, for every pack built on the shared mapper.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { AdapterEvent, FlowControlledAdapterEventSink } from '../src/harness-host/adapter.js';
import {
  AcpTranscriptMapper,
  createAcpTranscriptState,
  type AcpTranscriptSession,
} from '../src/harness-host/packs/acp/transcriptMapper.js';
import {
  MAX_PENDING_THOUGHT_CHARS,
  appendThought,
  createAcpThoughtState,
  takeThoughtUpserts,
  thoughtItemId,
} from '../src/harness-host/packs/acp/thoughts.js';
import { COPILOT_TRANSCRIPT } from '../src/harness-host/packs/copilot/transcript.js';
import { GROK_BUILD_TRANSCRIPT } from '../src/harness-host/packs/grok_build/transcript.js';
import { KIMI_CODE_TRANSCRIPT } from '../src/harness-host/packs/kimi_code/transcript.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';

function harness(descriptor: typeof KIMI_CODE_TRANSCRIPT) {
  const events: HarnessEvent[] = [];
  const record = (_sessionId: string | null, event: AdapterEvent) => { events.push(event.event); };
  const flow: FlowControlledAdapterEventSink = {
    emitDurable: async (sessionId, event) => record(sessionId, event),
    emitCoalesced: record,
    tryEmitTransient: (sessionId, event) => { record(sessionId, event); return true; },
  };
  const session: AcpTranscriptSession = {
    sessionId: 'conversation-1', bindingGeneration: 1, nativeSessionId: 'native-1', worktreePath: '/tmp/worktree',
    modelId: null, transcriptProtocol: 'v2', activeExecTurnId: 'exec-turn-1',
  };
  let sequence = 0;
  const mapper = new AcpTranscriptMapper(descriptor, () => {}, flow);
  const state = createAcpTranscriptState();
  return {
    events,
    think: (text: string) => mapper.handleUpdate(session, state, {
      sessionUpdate: 'agent_thought_chunk', messageId: 'message-1', content: { type: 'text', text },
    }, (prefix) => `${prefix}:${++sequence}`),
    tool: (toolCallId: string) => mapper.handleUpdate(session, state, {
      sessionUpdate: 'tool_call', toolCallId, title: 'Read file', status: 'completed',
    }, (prefix) => `${prefix}:${++sequence}`),
    complete: () => mapper.completeMessages(session, state),
  };
}

const summary = (event: HarnessEvent) => {
  if (event.kind === 'reasoning_delta') return ['live', event.itemId, event.text];
  if (event.kind === 'item_upsert') {
    const storage = event.blocks[0]?.storage;
    return [event.semanticType, event.nativeItemId, storage?.kind === 'inline_text' ? storage.text : null];
  }
  return [event.kind];
};

test('thinking streams live and is saved before the tool it led to and after it, in order', async () => {
  for (const descriptor of [KIMI_CODE_TRANSCRIPT, GROK_BUILD_TRANSCRIPT, COPILOT_TRANSCRIPT]) {
    const run = harness(descriptor);

    assert.equal(await run.think('Looking for '), true);
    await run.think('the config');
    await run.tool('tool-1');
    await run.think('Found it');
    await run.complete();

    assert.deepEqual(run.events.map(summary), [
      ['live', 'message-1:thought:0', 'Looking for '],
      ['live', 'message-1:thought:0', 'the config'],
      ['assistant.reasoning', 'message-1:thought:0', 'Looking for the config'],
      ['tool.call', 'tool-1', null],
      ['live', 'message-1:thought:1', 'Found it'],
      ['assistant.reasoning', 'message-1:thought:1', 'Found it'],
    ], descriptor.harnessId);
  }
});

test('pending thoughts are bounded, and taking them empties the buffer and starts a new run', () => {
  const state = createAcpThoughtState();
  const id = thoughtItemId(state, 'message-1', 'exec-turn-1');
  assert.equal(id, 'message-1:thought:0');
  assert.equal(thoughtItemId(state, undefined, 'exec-turn-1'), 'turn-exec-turn-1:thought:0');

  appendThought(state, id, 'x'.repeat(MAX_PENDING_THOUGHT_CHARS));
  appendThought(state, id, 'more');
  assert.equal(state.thoughts.get(id)?.length, MAX_PENDING_THOUGHT_CHARS);

  assert.equal(takeThoughtUpserts(state).length, 1);
  assert.equal(state.thoughts.size, 0);
  assert.equal(thoughtItemId(state, 'message-1', 'exec-turn-1'), 'message-1:thought:1');
  assert.deepEqual(takeThoughtUpserts(state), []);
});
