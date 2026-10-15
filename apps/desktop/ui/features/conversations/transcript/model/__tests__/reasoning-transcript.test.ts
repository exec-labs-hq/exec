import { expect, test, vi } from 'vitest';

import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { buildHarnessTranscript, parseHarnessActivity } from '../harness-transcript/public.js';
import { applyDeltaFragments, eventDeltaFragment, visibleDeltaTails } from '../stream.js';
import type { HarnessEventEnvelope } from '../../../../../../../../packages/core/src/harness-host/protocol.js';

function block(text: string): HarnessContentBlock {
  return {
    id: 'block-1', blockKey: 'reasoning', ordinal: 0, contentModelVersion: 1, semanticType: 'assistant.reasoning',
    relation: null, label: null, mediaType: 'text/plain', revision: 1, storage: { kind: 'inline_text', text },
    metadata: null, complete: true, contentSha256: null, byteCount: null,
  };
}

function ledgerItem(id: string, sequence: number, overrides: Partial<HarnessLedgerItem>): HarnessLedgerItem {
  return {
    id, sequence, source: 'harness', kind: 'activity', turnId: 'turn-1', parentItemId: null, textContent: null,
    payloadJson: null, contentSha256: null, createdAt: 1, contentBlocks: [], contentBlocksTruncated: false,
    ...overrides,
  };
}

/** Saved reasoning exactly as the ledger stores it: an activity item with its own payload. */
const reasoning = (sequence: number, text: string) => ledgerItem(`reasoning-${sequence}`, sequence, {
  payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'rs-1', status: 'succeeded', semanticType: 'assistant.reasoning' }),
  contentBlocks: text ? [block(text)] : [],
});
const tool = (sequence: number) => ledgerItem(`tool-${sequence}`, sequence, {
  payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'tool-1', label: 'Read file', status: 'succeeded', semanticType: 'tool.call' }),
});

test('saved reasoning is its own row, in turn order, and never a tool step', () => {
  const user = ledgerItem('user-1', 1, { source: 'user', kind: 'user_message', textContent: 'Fix it' });
  const [turn] = buildHarnessTranscript([user, reasoning(2, 'Reading the file'), tool(3)]);

  expect(turn?.kind === 'turn' && turn.rows.map((row) => row.kind)).toEqual(['reasoning', 'activity_run']);
  expect(parseHarnessActivity(reasoning(2, 'Reading the file'))).toBeNull();
});

test('a reserved reasoning item without text draws no row', () => {
  const user = ledgerItem('user-1', 1, { source: 'user', kind: 'user_message', textContent: 'Fix it' });
  const [turn] = buildHarnessTranscript([user, reasoning(2, '')]);

  expect(turn?.kind === 'turn' && turn.rows).toEqual([]);
});

test('live reasoning is its own tail and retires only when its saved text arrives', () => {
  const envelope = (kind: 'message_delta' | 'reasoning_delta', text: string) =>
    ({ eventId: 'e', sessionId: 'c', sequence: 1, at: 1, execTurnId: 'turn-1', event: { kind, itemId: 'rs-1', text } }) as HarnessEventEnvelope;
  const fragments = [
    eventDeltaFragment(envelope('reasoning_delta', 'Reading ')),
    eventDeltaFragment(envelope('reasoning_delta', 'the file')),
    eventDeltaFragment(envelope('message_delta', 'Done')),
  ].flatMap((fragment) => fragment ? [fragment] : []);
  const tails = applyDeltaFragments([], 'c', fragments, () => 0);

  expect(tails.map((tail) => [tail.reasoning ?? false, tail.text])).toEqual([[true, 'Reading the file'], [false, 'Done']]);
  expect(visibleDeltaTails(tails, [reasoning(2, '')], 'c').some((tail) => tail.reasoning)).toBe(true);
  expect(visibleDeltaTails(tails, [reasoning(2, 'Reading the file')], 'c').some((tail) => tail.reasoning)).toBe(false);
});

test('answer tails never read item payloads, and a payload is parsed once per item', () => {
  const parse = vi.spyOn(JSON, 'parse');
  const activity = {
    id: 'a-1', sequence: 1, source: 'harness', kind: 'activity', turnId: 't', parentItemId: null,
    textContent: null, payloadJson: JSON.stringify({ itemId: 'x', semanticType: 'tool.command' }),
    contentSha256: null, createdAt: 1, contentBlocks: [], contentBlocksTruncated: false,
  } as HarnessLedgerItem;
  const answer = { conversationId: 'c', execTurnId: 't', itemId: 'm', baselineAssistantSequence: 0, text: 'x', bytes: 1 };
  visibleDeltaTails([answer], [activity], 'c');
  expect(parse).not.toHaveBeenCalled();

  const reasoning = { ...answer, itemId: 'r', reasoning: true as const };
  visibleDeltaTails([reasoning], [activity], 'c');
  visibleDeltaTails([reasoning], [activity], 'c');
  expect(parse).toHaveBeenCalledTimes(1);
  parse.mockRestore();
});
