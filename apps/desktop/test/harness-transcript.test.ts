import assert from 'node:assert/strict';
import test from 'node:test';

import type { HarnessLedgerItem } from '../ui/shared/ipc.js';
import { buildHarnessTranscript } from '../ui/console/harness-transcript.js';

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
    ...overrides,
  };
}

test('one normalized harness turn becomes one hierarchical transcript turn', () => {
  const transcript = buildHarnessTranscript([
    item({ id: 'user-1', kind: 'user_message', source: 'user', sequence: 1, textContent: 'Inspect the repository' }),
    item({ id: 'state-start', kind: 'state', sequence: 2, payloadJson: JSON.stringify({ kind: 'turn', nativeTurnId: 'native-1', status: 'started' }) }),
    item({ id: 'activity-start', kind: 'activity', sequence: 3, payloadJson: JSON.stringify({ kind: 'activity', itemId: 'tool-1', label: 'Reading files', status: 'started' }) }),
    item({ id: 'activity-end', kind: 'activity', sequence: 4, payloadJson: JSON.stringify({ kind: 'activity', itemId: 'tool-1', label: 'Reading files', detail: '4 files', status: 'succeeded' }) }),
    item({ id: 'assistant-1', kind: 'assistant_message', sequence: 5, textContent: 'Here is what I found.' }),
    item({ id: 'state-end', kind: 'state', sequence: 6, payloadJson: JSON.stringify({ kind: 'turn', nativeTurnId: 'native-1', status: 'completed' }) }),
  ]);

  assert.equal(transcript.length, 1);
  assert.equal(transcript[0]?.kind, 'turn');
  if (transcript[0]?.kind !== 'turn') return;
  assert.equal(transcript[0].userItem?.id, 'user-1');
  assert.equal(transcript[0].status, 'completed');
  assert.deepEqual(transcript[0].activities, [{
    id: 'tool-1', label: 'Reading files', detail: '4 files', status: 'completed',
  }]);
  assert.deepEqual(transcript[0].contentItems.map((entry) => entry.id), ['assistant-1']);
});

test('terminal harness failures remain visible inside their owning turn', () => {
  const transcript = buildHarnessTranscript([
    item({ id: 'command-1', kind: 'command', source: 'user', sequence: 1, textContent: '/review' }),
    item({ id: 'error-1', kind: 'error', sequence: 2, payloadJson: JSON.stringify({ kind: 'error', failure: { message: 'The model connection closed.', retryable: true } }) }),
    item({ id: 'state-failed', kind: 'state', sequence: 3, payloadJson: JSON.stringify({ kind: 'turn', nativeTurnId: 'native-1', status: 'failed' }) }),
  ]);

  assert.equal(transcript[0]?.kind, 'turn');
  if (transcript[0]?.kind !== 'turn') return;
  assert.equal(transcript[0].status, 'failed');
  assert.equal(transcript[0].contentItems[0]?.kind, 'error');
});

test('legacy unowned assistant messages are preserved instead of disappearing', () => {
  const transcript = buildHarnessTranscript([
    item({ id: 'assistant-old', kind: 'assistant_message', turnId: null, textContent: 'Recovered reply' }),
  ]);

  assert.deepEqual(transcript.map((entry) => entry.kind), ['standalone']);
});
