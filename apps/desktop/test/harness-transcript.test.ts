import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import type { HarnessLedgerItem, HarnessLedgerTurn } from '../ui/entities/harness/model/ledger.js';
import {
  lastHarnessLedgerSequence,
  mergeHarnessLedgerItems,
  mergeHarnessLedgerTurns,
} from '../ui/features/conversations/transcript/model/ledger.js';
import {
  applyDeltaFragments,
  appendTurnDeltaTail,
  visibleDeltaTails,
  artifactFileName,
  artifactPresentation,
  buildHarnessTranscript,
  createTurnDeltaTail,
  genericContentFallback,
  inspectableContent,
  formatTurnOutcome,
  MAX_DELTA_TAIL_BYTES,
  nextTranscriptLiveTailState,
  turnOutcome,
} from '../ui/features/conversations/transcript/model/harness-transcript/public.js';

const source = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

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

test('ledger refreshes replace matching records, preserve order, and keep the newest sequence', () => {
  const current = [
    item({ id: 'second', kind: 'assistant_message', sequence: 2, textContent: 'before' }),
    item({ id: 'first', kind: 'user_message', sequence: 1 }),
  ];
  const mergedItems = mergeHarnessLedgerItems(current, [
    item({ id: 'second', kind: 'assistant_message', sequence: 2, textContent: 'after' }),
    item({ id: 'third', kind: 'assistant_message', sequence: 3 }),
  ]);
  assert.deepEqual(mergedItems.map((entry) => entry.id), ['first', 'second', 'third']);
  assert.equal(mergedItems[1]?.textContent, 'after');
  assert.equal(lastHarnessLedgerSequence(mergedItems, 0), 3);
  assert.equal(lastHarnessLedgerSequence([], 7), 7);

  const turn = (id: string, ordinal: number): HarnessLedgerTurn => ({
    id,
    userItemId: `user:${id}`,
    ordinal,
    lifecycleState: null,
    terminalState: null,
    terminalAssistantContract: null,
    outputDisposition: null,
    integrityState: null,
    integrityCode: null,
    integrityCategory: null,
    integrityEventId: null,
    integrityDetail: null,
    settledAt: null,
    completedAt: null,
  });
  assert.deepEqual(
    mergeHarnessLedgerTurns([turn('later', 2)], [turn('first', 1)]).map((entry) => entry.id),
    ['first', 'later'],
  );
});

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

test('known tool content and unknown inline content are inspectable while remote artifacts remain contained', () => {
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
  // An unrecognized semantic type is forwarded: agents change event shapes without notice.
  assert.equal(
    inspectableContent({ ...known, semanticType: 'vendor.private.v9' }),
    '{\n  "command": "npm test"\n}',
  );
  // Only a remote artifact stays contained, because its bytes are streamed by the viewer.
  assert.equal(
    inspectableContent({
      ...known,
      semanticType: 'vendor.private.v9',
      storage: { kind: 'artifact' as const, artifactId: 'art_1' },
    }),
    null,
  );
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

test('final transcript projection owns Console-independent contracts', () => {
  for (const path of [
    '../ui/features/conversations/transcript/model/harness-transcript/contracts.ts',
    '../ui/features/conversations/transcript/model/harness-transcript/content.ts',
    '../ui/features/conversations/transcript/model/harness-transcript/outcomes.ts',
    '../ui/features/conversations/transcript/model/harness-transcript/projection.ts',
    '../ui/features/conversations/transcript/model/harness-transcript/public.ts',
    '../ui/features/conversations/transcript/components/GenericContentBlocks.tsx',
    '../ui/features/conversations/transcript/components/useArtifactOutput.ts',
    '../ui/features/conversations/transcript/components/TranscriptItem.tsx',
    '../ui/features/conversations/transcript/components/TranscriptTurn.tsx',
  ]) {
    assert.doesNotMatch(source(path), /console\/harness-transcript/);
  }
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
