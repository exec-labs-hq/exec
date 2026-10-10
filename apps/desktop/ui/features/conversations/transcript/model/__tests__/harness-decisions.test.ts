import { expect, test } from 'vitest';

import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import {
  pendingHarnessDecisions,
  settledHarnessDecisions,
} from '../harness-decisions.js';

function item(overrides: Partial<HarnessLedgerItem>): HarnessLedgerItem {
  return {
    id: 'item',
    sequence: 1,
    source: 'host',
    kind: 'state',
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

const approvalRequestItem = item({
  id: 'req_approval',
  kind: 'approval_request',
  payloadJson: JSON.stringify({
    kind: 'approval_request',
    nativeRequestId: 'n1',
    title: 'Run this command?',
    summary: 'npm test',
    options: [
      { id: 'allow_once', label: 'Allow once', allows: true },
      { id: 'deny', label: "Don't allow", allows: false },
    ],
  }),
});

const questionRequestItem = item({
  id: 'req_question',
  kind: 'question',
  payloadJson: JSON.stringify({
    kind: 'question',
    nativeRequestId: 'n2',
    prompt: 'Which test runner?',
    choices: ['node:test'],
  }),
});

test('an answered approval becomes a settled receipt with the chosen option label', () => {
  const response = item({
    id: 'res_approval',
    kind: 'approval_response',
    payloadJson: JSON.stringify({ nativeRequestId: 'n1', response: { decision: 'allow_once', allow: true } }),
  });

  const settled = settledHarnessDecisions([approvalRequestItem, response]);

  expect(settled).toEqual([
    { kind: 'approval', itemId: 'req_approval', prompt: 'Run this command?', summary: 'npm test', answer: 'Allow once' },
  ]);
  // And it is no longer pending.
  expect(pendingHarnessDecisions([approvalRequestItem, response])).toEqual([]);
});

test('an answered question becomes a settled receipt carrying the answer text', () => {
  const response = item({
    id: 'res_question',
    kind: 'approval_response',
    textContent: 'node:test',
    payloadJson: JSON.stringify({ nativeRequestId: 'n2', response: { answer: 'node:test' } }),
  });

  const settled = settledHarnessDecisions([questionRequestItem, response]);

  expect(settled).toEqual([
    { kind: 'question', itemId: 'req_question', prompt: 'Which test runner?', answer: 'node:test' },
  ]);
});

test('an unanswered request produces no receipt and stays pending', () => {
  expect(settledHarnessDecisions([approvalRequestItem])).toEqual([]);
  expect(pendingHarnessDecisions([approvalRequestItem])).toHaveLength(1);
});

test('a declined approval falls back to a readable answer', () => {
  const response = item({
    id: 'res_declined',
    kind: 'approval_response',
    payloadJson: JSON.stringify({ nativeRequestId: 'n1', response: { decision: 'deny', allow: false } }),
  });

  const settled = settledHarnessDecisions([approvalRequestItem, response]);

  expect(settled[0]?.answer).toBe("Don't allow");
});

test('handles an approval_response with missing inner response payload gracefully', () => {
  const response = item({
    id: 'res_missing_inner',
    kind: 'approval_response',
    payloadJson: JSON.stringify({ nativeRequestId: 'n1' }),
  });

  const settled = settledHarnessDecisions([approvalRequestItem, response]);
  expect(settled).toHaveLength(1);
  expect(settled[0]?.answer).toBe('Declined');
});

test('handles an approval_response with completely malformed payloadJson gracefully', () => {
  const response = item({
    id: 'res_invalid_json',
    kind: 'approval_response',
    payloadJson: '{ not valid json',
  });

  const settled = settledHarnessDecisions([approvalRequestItem, response]);
  expect(settled).toEqual([]);
});

test('falls back to Allowed/Declined when decision id does not match options', () => {
  const allowedResponse = item({
    id: 'res_unknown_allow',
    kind: 'approval_response',
    payloadJson: JSON.stringify({ nativeRequestId: 'n1', response: { decision: 'other', allow: true } }),
  });
  expect(settledHarnessDecisions([approvalRequestItem, allowedResponse])[0]?.answer).toBe('Allowed');

  const declinedResponse = item({
    id: 'res_unknown_deny',
    kind: 'approval_response',
    payloadJson: JSON.stringify({ nativeRequestId: 'n1', response: { decision: 'other', allow: false } }),
  });
  expect(settledHarnessDecisions([approvalRequestItem, declinedResponse])[0]?.answer).toBe('Declined');
});

test('handles a question response with empty answer gracefully without throwing', () => {
  const response = item({
    id: 'res_empty_question',
    kind: 'approval_response',
    payloadJson: JSON.stringify({ nativeRequestId: 'n2', response: {} }),
  });

  const settled = settledHarnessDecisions([questionRequestItem, response]);
  expect(settled).toEqual([
    { kind: 'question', itemId: 'req_question', prompt: 'Which test runner?', answer: '' },
  ]);
});


test('only unanswered, well-formed native decisions are restored from the ledger', () => {
  const answered = item({
    id: 'answer-1',
    kind: 'approval_response',
    source: 'user',
    payloadJson: JSON.stringify({ nativeRequestId: 'n1', response: { allow: true } }),
  });
  const malformed = item({ id: 'bad-request', kind: 'question', payloadJson: '{not json' });

  const decisions = pendingHarnessDecisions([approvalRequestItem, questionRequestItem, answered, malformed]);

  expect(decisions.map((decision) => decision.request.nativeRequestId)).toEqual(['n2']);
  expect(decisions[0]?.kind).toBe('question');
});
