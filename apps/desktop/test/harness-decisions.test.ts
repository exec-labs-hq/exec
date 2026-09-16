import assert from 'node:assert/strict';
import test from 'node:test';

import type { HarnessLedgerItem } from '../ui/entities/harness/model/ledger.js';
import { pendingHarnessDecisions } from '../ui/features/conversations/transcript/model/harness-decisions.js';

function item(overrides: Partial<HarnessLedgerItem> & Pick<HarnessLedgerItem, 'id' | 'kind'>): HarnessLedgerItem {
  return {
    sequence: 1,
    source: 'harness',
    turnId: null,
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

test('only unanswered, well-formed native decisions are restored from the ledger', () => {
  const decisions = pendingHarnessDecisions([
    item({
      id: 'approval-1',
      kind: 'approval_request',
      payloadJson: JSON.stringify({
        kind: 'approval_request', nativeRequestId: 'native-approval-1', title: 'Run this command?', summary: 'The agent needs permission.',
        options: [{ id: 'allow_once', label: 'Allow once', allows: true }],
      }),
    }),
    item({
      id: 'question-1',
      kind: 'question',
      payloadJson: JSON.stringify({ kind: 'question', nativeRequestId: 'native-question-1', prompt: 'Which approach?' }),
    }),
    item({
      id: 'answer-1',
      kind: 'approval_response',
      source: 'user',
      payloadJson: JSON.stringify({ nativeRequestId: 'native-approval-1', response: { allow: true } }),
    }),
    item({ id: 'bad-request', kind: 'question', payloadJson: '{not json' }),
  ]);

  assert.deepEqual(decisions.map((decision) => decision.request.nativeRequestId), ['native-question-1']);
  assert.equal(decisions[0]?.kind, 'question');
});
