import assert from 'node:assert/strict';
import test from 'node:test';

import {
  projectUniversalTool,
  universalToolBlocks,
} from '../src/harness-host/universalToolProjection.js';

/**
 * The universal projection is how Exec survives coding agents changing their
 * event shapes: whatever an agent emits, its arguments and result must land in
 * input and output, and anything unrecognized must still be forwarded, never
 * dropped and never guessed at by hardcoded vendor keys.
 */

test('input and output are drawn from the first matching generic key', () => {
  const projection = projectUniversalTool({
    id: 'x',
    type: 'someFutureToolCall',
    tool: 'spawnAgent',
    arguments: { task: 'check the UI' },
    result: 'the UI renders workers inline',
  });
  assert.deepEqual(projection.identity, { tool: 'spawnAgent' });
  assert.deepEqual(projection.input, { key: 'arguments', value: { task: 'check the UI' } });
  assert.deepEqual(projection.output, { key: 'result', value: 'the UI renders workers inline' });
  assert.equal(projection.details, null);
});

test('unrecognized fields are forwarded verbatim as details, never dropped', () => {
  const projection = projectUniversalTool({
    id: 'x',
    type: 'brandNewThing',
    status: 'completed',
    somethingWeHaveNeverSeen: { nested: [1, 2, 3] },
    another: 'value',
  });
  assert.deepEqual(projection.details, {
    somethingWeHaveNeverSeen: { nested: [1, 2, 3] },
    another: 'value',
  });
});

test('metadata and empty values never leak into any slot', () => {
  const projection = projectUniversalTool({
    id: 'x',
    type: 't',
    status: 'working',
    threadId: 'th',
    turnId: 'tn',
    itemId: 'it',
    input: null,
    output: undefined,
  });
  assert.equal(projection.identity, null);
  assert.equal(projection.input, null);
  assert.equal(projection.output, null);
  assert.equal(projection.details, null);
});

test('blocks use stable ordinals per slot so revisions never reorder them', () => {
  const started = universalToolBlocks({ type: 't', tool: 'x', input: { a: 1 } }, 0).map((b) => b.block);
  const completed = universalToolBlocks(
    { type: 't', tool: 'x', input: { a: 1 }, output: 'done' },
    1,
  ).map((b) => b.block);

  const ordinalOf = (blocks: typeof started, key: string): number | undefined =>
    blocks.find((block) => block?.blockKey === key)?.ordinal;

  // The identity and input blocks keep their ordinal even though output appears
  // only in the completed revision. A shifting ordinal would quarantine the turn.
  assert.equal(ordinalOf(started, 'tool'), ordinalOf(completed, 'tool'));
  assert.equal(ordinalOf(started, 'input'), ordinalOf(completed, 'input'));
  assert.ok(completed.some((block) => block?.blockKey === 'output'));
});

test('a string output renders as text, a structured output as json', () => {
  const [textOut] = universalToolBlocks({ type: 't', output: 'plain text' }, 1)
    .map((b) => b.block)
    .filter((b) => b?.blockKey === 'output');
  assert.equal(textOut?.mediaType, 'text/plain');

  const [jsonOut] = universalToolBlocks({ type: 't', output: { ok: true } }, 1)
    .map((b) => b.block)
    .filter((b) => b?.blockKey === 'output');
  assert.equal(jsonOut?.mediaType, 'application/json');
});
