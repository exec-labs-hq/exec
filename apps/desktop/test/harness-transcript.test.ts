import assert from 'node:assert/strict';
import test from 'node:test';

import type { HarnessLedgerItem } from '../ui/shared/ipc.js';
import {
  advanceTurnDeltaTail,
  appendTurnDeltaTail,
  artifactFileName,
  artifactPresentation,
  buildHarnessTranscript,
  createTurnDeltaTail,
  genericContentFallback,
  inspectableContent,
  formatTurnOutcome,
  MAX_DELTA_TAIL_BYTES,
  turnOutcome,
} from '../ui/console/harness-transcript.js';

test('artifact controls never decode image or binary bytes as transcript text', () => {
  assert.equal(artifactPresentation('text/plain'), 'text');
  assert.equal(artifactPresentation('application/vnd.api+json'), 'text');
  assert.equal(artifactPresentation('image/png'), 'image');
  assert.equal(artifactPresentation('application/zip'), 'binary');
  assert.equal(artifactPresentation(null), 'binary');
  assert.equal(artifactFileName('Test output', 'image/png'), 'Test output.png');
  assert.equal(artifactFileName('Archive', 'application/zip'), 'Archive.zip');
});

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
  assert.equal(transcript[0].rows[0]?.kind, 'activity_run');
  const activities = transcript[0].rows[0]?.kind === 'activity_run'
    ? transcript[0].rows[0].activities
    : [];
  assert.deepEqual(activities, [{
    id: 'tool-1', label: 'Reading files', detail: '4 files', status: 'completed',
  }]);
  assert.equal(transcript[0].rows[1]?.kind, 'item');
  if (transcript[0].rows[1]?.kind === 'item') {
    assert.equal(transcript[0].rows[1].item.id, 'assistant-1');
  }
});

test('unknown semantic content projects to a safe generic fallback without raw JSON', () => {
  const fallback = genericContentFallback({
    id: 'block-1',
    blockKey: 'vendor-diagram',
    ordinal: 0,
    contentModelVersion: 1,
    semanticType: 'diagram.v2',
    relation: 'vendor.output.diagram',
    label: 'Diagram source',
    mediaType: 'text/vnd.diagram',
    revision: 1,
    storage: { kind: 'inline_json', value: { source: 'secret body must stay collapsed' } },
    metadata: { renderer: 'vendor-native', privatePath: '/private/worktree' },
    complete: true,
    contentSha256: 'abc',
    byteCount: 42,
  });

  assert.equal(fallback.label, 'Diagram source');
  assert.equal(fallback.semanticType, 'diagram.v2');
  assert.equal(fallback.relation, 'vendor.output.diagram');
  assert.deepEqual(fallback.metadataKeys, ['privatePath', 'renderer']);
  assert.equal(JSON.stringify(fallback).includes('secret body'), false);
  assert.equal(JSON.stringify(fallback).includes('/private/worktree'), false);
});

test('known tool content remains inspectable while unknown bodies remain contained', () => {
  const known = {
    id: 'block-known',
    blockKey: 'input',
    ordinal: 0,
    contentModelVersion: 1,
    semanticType: 'tool.input.command',
    relation: null,
    label: 'Input',
    mediaType: 'application/json',
    revision: 1,
    storage: { kind: 'inline_json' as const, value: { command: 'npm test' } },
    metadata: null,
    complete: true,
    contentSha256: 'abc',
    byteCount: 22,
  };
  assert.equal(inspectableContent(known), '{\n  "command": "npm test"\n}');
  assert.equal(inspectableContent({ ...known, semanticType: 'vendor.private.v9' }), null);
});

test('every mapper-owned visible semantic family remains inspectable', () => {
  const block = {
    id: 'block-known',
    blockKey: 'value',
    ordinal: 0,
    contentModelVersion: 1,
    relation: null,
    label: 'Value',
    mediaType: 'text/plain',
    revision: 1,
    storage: { kind: 'inline_text' as const, text: 'visible value' },
    metadata: null,
    complete: true,
    contentSha256: 'abc',
    byteCount: 13,
  };
  for (const semanticType of [
    'assistant.text',
    'assistant.content.text',
    'process.result',
    'process.stdout',
    'process.stderr',
    'tool.terminal',
    'tool.locations',
  ]) {
    assert.equal(inspectableContent({ ...block, semanticType }), 'visible value', semanticType);
  }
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
  assert.equal(transcript[0].rows[0]?.kind, 'item');
  if (transcript[0].rows[0]?.kind === 'item') {
    assert.equal(transcript[0].rows[0].item.kind, 'error');
  }
});

test('legacy unowned assistant messages are preserved instead of disappearing', () => {
  const transcript = buildHarnessTranscript([
    item({ id: 'assistant-old', kind: 'assistant_message', turnId: null, textContent: 'Recovered reply' }),
  ]);

  assert.deepEqual(transcript.map((entry) => entry.kind), ['standalone']);
});

test('message completion keeps the turn tail until newer saved assistant content is loaded', () => {
  const tail = createTurnDeltaTail({
    conversationId: 'conversation-1',
    execTurnId: 'turn-1',
    baselineAssistantSequence: 7,
    text: 'The durable answer',
  });

  const afterCompletion = advanceTurnDeltaTail(tail, {
    kind: 'message_completed',
    conversationId: 'conversation-1',
    execTurnId: 'turn-1',
    newestAssistantSequence: 7,
  });
  assert.deepEqual(afterCompletion, tail, 'completion alone cannot remove visible text');

  const afterCommit = advanceTurnDeltaTail(afterCompletion, {
    kind: 'ledger_loaded',
    conversationId: 'conversation-1',
    execTurnId: 'turn-1',
    newestAssistantSequence: 8,
  });
  assert.equal(afterCommit, null, 'a newer saved assistant row replaces the tail');
});

test('an incomplete persistence result suppresses plain successful completion', () => {
  assert.equal(
    turnOutcome('completed', true),
    'Some conversation output is not saved.',
  );
});

test('materialized terminal and output axes have one deterministic formatter', () => {
  assert.deepEqual(formatTurnOutcome('completed', 'missing'), {
    primary: 'Task finished, but some conversation output is missing.',
    tone: 'muted',
  });
  assert.deepEqual(formatTurnOutcome('failed', 'partial'), {
    primary: 'Task could not finish',
    secondary: 'Some saved output is incomplete.',
    tone: 'danger',
  });
});

test('text and tool activity retain strict chronology with adjacent-only grouping', () => {
  const transcript = buildHarnessTranscript([
    item({ id: 'text-1', kind: 'assistant_message', sequence: 1, textContent: 'First' }),
    item({ id: 'tool-1', kind: 'activity', sequence: 2, payloadJson: JSON.stringify({ itemId: 'tool-1', label: 'Search', status: 'succeeded' }) }),
    item({ id: 'text-2', kind: 'assistant_message', sequence: 3, textContent: 'Second' }),
    item({ id: 'tool-2', kind: 'activity', sequence: 4, payloadJson: JSON.stringify({ itemId: 'tool-2', label: 'Edit', status: 'succeeded' }) }),
    item({ id: 'text-3', kind: 'assistant_message', sequence: 5, textContent: 'Third' }),
  ]);
  assert.equal(transcript[0]?.kind, 'turn');
  if (transcript[0]?.kind !== 'turn') return;
  assert.deepEqual(transcript[0].rows.map((row) => row.kind), [
    'item', 'activity_run', 'item', 'activity_run', 'item',
  ]);
});

test('streaming assistant text keeps a bounded sliding UTF-8 tail', () => {
  const tail = createTurnDeltaTail({
    conversationId: 'conversation-1',
    execTurnId: 'turn-1',
    baselineAssistantSequence: 0,
    text: 'a'.repeat(MAX_DELTA_TAIL_BYTES),
  });
  const next = appendTurnDeltaTail(tail, `prefix-${'🙂'.repeat(100)}`);
  assert.ok(new TextEncoder().encode(next.text).byteLength <= MAX_DELTA_TAIL_BYTES);
  assert.ok(next.text.endsWith('🙂'.repeat(100)));
});

test('delta-tail trimming performs a bounded number of full UTF-8 encodes', () => {
  const OriginalTextEncoder = globalThis.TextEncoder;
  let calls = 0;
  class CountingTextEncoder extends OriginalTextEncoder {
    override encode(input?: string): Uint8Array<ArrayBuffer> {
      calls += 1;
      return super.encode(input);
    }
  }
  globalThis.TextEncoder = CountingTextEncoder;
  try {
    appendTurnDeltaTail(createTurnDeltaTail({
      conversationId: 'conversation-1',
      execTurnId: 'turn-1',
      baselineAssistantSequence: 0,
      text: 'a'.repeat(MAX_DELTA_TAIL_BYTES),
    }), '🙂'.repeat(1_000));
    assert.ok(calls <= 2, `tail trimming encoded the full suffix ${calls} times`);
  } finally {
    globalThis.TextEncoder = OriginalTextEncoder;
  }
});

test('a multi-message turn restarts its delta baseline after each saved segment', () => {
  const first = createTurnDeltaTail({
    conversationId: 'conversation-1',
    execTurnId: 'turn-1',
    baselineAssistantSequence: 0,
    text: 'First segment',
  });
  assert.equal(advanceTurnDeltaTail(first, {
    kind: 'ledger_loaded',
    conversationId: 'conversation-1',
    execTurnId: 'turn-1',
    newestAssistantSequence: 1,
  }), null);

  const second = createTurnDeltaTail({
    conversationId: 'conversation-1',
    execTurnId: 'turn-1',
    baselineAssistantSequence: 1,
    text: 'Second segment',
  });
  assert.deepEqual(advanceTurnDeltaTail(second, {
    kind: 'message_completed',
    conversationId: 'conversation-1',
    execTurnId: 'turn-1',
    newestAssistantSequence: 1,
  }), second);
  assert.equal(advanceTurnDeltaTail(second, {
    kind: 'ledger_loaded',
    conversationId: 'conversation-1',
    execTurnId: 'turn-1',
    newestAssistantSequence: 2,
  }), null);
});
