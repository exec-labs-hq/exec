import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import {
  applyDeltaFragments,
  appendTurnDeltaTail,
  visibleDeltaTails,
  createTurnDeltaTail,
  MAX_DELTA_TAIL_BYTES,
  nextTranscriptLiveTailState,
} from '../harness-transcript/public.js';
import { assistantMessageKey, liveTailMessageKey, turnIdOfMessageKey } from '../stream.js';

function item(overrides: Partial<HarnessLedgerItem> & Pick<HarnessLedgerItem, 'id' | 'kind'>): HarnessLedgerItem {
  return {
    sequence: 1,
    source: 'harness',
    turnId: 'turn-1',
    parentItemId: null,
    textContent: null,
    payloadJson: null,
    contentSha256: null,
    createdAt: 1,
    contentBlocks: [],
    contentBlocksTruncated: false,
    ...overrides,
  };
}

test('streamed text is retired by its own saved record, not by any newer message', () => {
  // One turn, two assistant messages, which is what a tool call produces. The
  // second message must not append onto the first, and the first message being
  // saved must not erase the second's live text.
  const baseline = (): number => 0;
  const streamed = applyDeltaFragments([], 'conversation-1', [
    { execTurnId: 'turn-1', itemId: 'message-1', text: 'checking' },
    { execTurnId: 'turn-1', itemId: 'message-2', text: 'It printed hi' },
  ], baseline);

  assert.deepEqual(streamed.map((tail) => tail.text), ['checking', 'It printed hi']);

  const savedFirst = [item({
    id: 'canonical:1',
    kind: 'assistant_message',
    sequence: 4,
    turnId: 'turn-1',
    textContent: 'checking',
    payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'message-1' }),
  })];
  assert.deepEqual(
    visibleDeltaTails(streamed, savedFirst, 'conversation-1').map((tail) => tail.itemId),
    ['message-2'],
    'saving one message retires only that message',
  );

  const savedBoth = [...savedFirst, item({
    id: 'canonical:2',
    kind: 'assistant_message',
    sequence: 5,
    turnId: 'turn-1',
    textContent: 'It printed hi',
    payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'message-2' }),
  })];
  assert.deepEqual(visibleDeltaTails(streamed, savedBoth, 'conversation-1'), []);
});

test('history with no item ids still retires its tail by sequence', () => {
  // Rows written before items carried an id must not strand live text forever.
  const streamed = applyDeltaFragments([], 'conversation-1', [
    { execTurnId: 'turn-1', itemId: 'message-1', text: 'legacy' },
  ], () => 7);
  const legacy = [item({
    id: 'legacy-row',
    kind: 'assistant_message',
    sequence: 8,
    turnId: 'turn-1',
    textContent: 'legacy',
  })];
  assert.deepEqual(visibleDeltaTails(streamed, legacy, 'conversation-1'), []);
});

test('streamed text belonging to another conversation is never shown', () => {
  const streamed = applyDeltaFragments([], 'conversation-1', [
    { execTurnId: 'turn-1', itemId: 'message-1', text: 'private' },
  ], () => 0);
  assert.deepEqual(visibleDeltaTails(streamed, [], 'conversation-2'), []);
});

test('programmatic tail scrolling does not hide live generation as pending updates', () => {
  // A smooth browser scroll reports intermediate positions. Those events are
  // not evidence that the user intentionally left the live tail.
  assert.equal(nextTranscriptLiveTailState(true, true, {
    scrollHeight: 2_000,
    scrollTop: 1_200,
    clientHeight: 600,
  }), true);

  assert.equal(nextTranscriptLiveTailState(true, false, {
    scrollHeight: 2_000,
    scrollTop: 1_200,
    clientHeight: 600,
  }), false, 'a user scroll away still enables pending updates');
});

test('streaming assistant text keeps a bounded sliding UTF-8 tail', () => {
  const tail = createTurnDeltaTail({
    conversationId: 'conversation-1',
    itemId: 'message-1',
    execTurnId: 'turn-1',
    baselineAssistantSequence: 0,
    text: 'a'.repeat(MAX_DELTA_TAIL_BYTES),
  });
  const next = appendTurnDeltaTail(tail, `prefix-${'🙂'.repeat(100)}`);
  assert.ok(new TextEncoder().encode(next.text).byteLength <= MAX_DELTA_TAIL_BYTES);
  assert.ok(next.text.endsWith('🙂'.repeat(100)));
});

test('appending to a long answer costs the fragment, not the answer', () => {
  // Re-encoding the whole tail per fragment made a long response quadratic on
  // the render path, while the agent was still typing.
  const tail = createTurnDeltaTail({
    conversationId: 'conversation-1',
    itemId: 'message-1',
    execTurnId: 'turn-1',
    baselineAssistantSequence: 0,
    text: 'a'.repeat(MAX_DELTA_TAIL_BYTES / 2),
  });

  const OriginalTextEncoder = globalThis.TextEncoder;
  const encoded: number[] = [];
  class CountingTextEncoder extends OriginalTextEncoder {
    override encode(input?: string): Uint8Array<ArrayBuffer> {
      encoded.push(input?.length ?? 0);
      return super.encode(input);
    }
  }
  globalThis.TextEncoder = CountingTextEncoder;
  try {
    const next = appendTurnDeltaTail(tail, 'more text');
    assert.deepEqual(encoded, [9], 'only the fragment is encoded');
    assert.equal(next.bytes, tail.bytes + 9);

    encoded.length = 0;
    const overflowing = appendTurnDeltaTail(
      createTurnDeltaTail({
        conversationId: 'conversation-1',
        itemId: 'message-1',
        execTurnId: 'turn-1',
        baselineAssistantSequence: 0,
        text: 'a'.repeat(MAX_DELTA_TAIL_BYTES),
      }),
      '🙂'.repeat(1_000),
    );
    // The full encode happens only when the cap is actually reached.
    assert.ok(encoded.filter((length) => length > MAX_DELTA_TAIL_BYTES).length <= 1);
    assert.ok(new TextEncoder().encode(overflowing.text).byteLength <= MAX_DELTA_TAIL_BYTES);
    assert.equal(overflowing.bytes, new TextEncoder().encode(overflowing.text).byteLength);
  } finally {
    globalThis.TextEncoder = OriginalTextEncoder;
  }
});

test('a fragment for a message already being shown extends it in place', () => {
  const tails = applyDeltaFragments([], 'conversation-1', [
    { execTurnId: 'turn-1', itemId: 'message-1', text: 'First' },
    { execTurnId: 'turn-1', itemId: 'message-1', text: ' segment' },
  ], () => 0);
  assert.equal(tails.length, 1);
  assert.equal(tails[0]?.text, 'First segment');
  assert.equal(tails[0]?.bytes, 13, 'the carried size stays true without re-encoding the tail');
});

test('turnIdOfMessageKey stays in lockstep with assistantMessageKey and liveTailMessageKey', () => {
  const tailKey = liveTailMessageKey({ execTurnId: 'turn-uuid-42', itemId: 'item:with:colons' });
  const settledKey = assistantMessageKey(item({
    id: 'canonical:abc',
    kind: 'assistant_message',
    turnId: 'turn-uuid-42',
    payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'item:with:colons' }),
  }));
  assert.equal(settledKey, tailKey);
  assert.equal(turnIdOfMessageKey(tailKey), 'turn-uuid-42');
  assert.equal(turnIdOfMessageKey(`${settledKey}#0/0`), 'turn-uuid-42');
  assert.equal(turnIdOfMessageKey(assistantMessageKey(item({ id: 'x', kind: 'assistant_message', turnId: null }))), null);
});

function turn(
  id: string,
  terminalState: HarnessLedgerTurn['terminalState'],
  ordinal = 1,
): HarnessLedgerTurn {
  return {
    id,
    userItemId: `user-${id}`,
    ordinal,
    lifecycleState: terminalState ? 'settled' : 'active',
    terminalState,
    terminalAssistantContract: 'required',
    outputDisposition: terminalState ? 'present' : null,
    integrityState: null,
    integrityCode: null,
    integrityCategory: null,
    integrityEventId: null,
    integrityDetail: null,
    settledAt: terminalState ? 10 : null,
    completedAt: terminalState ? 10 : null,
  };
}

test('visibleDeltaTails retires unmatched tails once their turn settles, even when other messages are saved', () => {
  const savedEarlier = [item({
    id: 'canonical:earlier',
    kind: 'assistant_message',
    sequence: 2,
    turnId: 'turn-0',
    textContent: 'Earlier reply',
    payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'msg-earlier' }),
  })];

  const terminalStates: Array<NonNullable<HarnessLedgerTurn['terminalState']>> = [
    'completed',
    'failed',
    'interrupted',
    'cancelled',
  ];
  for (const terminalState of terminalStates) {
    const turnId = `turn-${terminalState}`;
    const tails = applyDeltaFragments([], 'conversation-1', [
      { execTurnId: turnId, itemId: `orphan-${terminalState}`, text: 'orphaned live tail' },
      { execTurnId: turnId, itemId: `reason-${terminalState}`, reasoning: true, text: 'orphaned reasoning' },
    ], () => 0);

    assert.deepEqual(
      visibleDeltaTails(tails, savedEarlier, 'conversation-1', [turn(turnId, terminalState)]),
      [],
      `settled turn (${terminalState}) must retire unmatched live tails`,
    );
  }

  // Active/unsettled turns must still keep their live tail visible when an earlier turn is saved.
  const activeTails = applyDeltaFragments([], 'conversation-1', [
    { execTurnId: 'turn-active', itemId: 'msg-active', text: 'still streaming' },
    { execTurnId: 'turn-unlisted', itemId: 'msg-unlisted', text: 'turn not yet in ledger' },
  ], () => 0);
  assert.deepEqual(
    visibleDeltaTails(activeTails, savedEarlier, 'conversation-1', [turn('turn-active', null)]).map((t) => t.itemId),
    ['msg-active', 'msg-unlisted'],
    'unsettled and not-yet-persisted turns remain visible while streaming',
  );
});
