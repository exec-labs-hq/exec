import assert from 'node:assert/strict';
import test from 'node:test';

import { delegationWorkerIds } from '../src/harness-host/delegationRefs.js';
import { preparePiToolOutput } from '../src/harness-host/packs/pi/mcp/toolOutput.js';
import { universalToolBlocks } from '../src/harness-host/universalToolProjection.js';
import { inlinePreparedBlocks, type PreparedContentBlock } from '../src/harness-host/transcriptV2.js';

const receipt = (i: number, state = 'starting') => ({
  workerId: `w_${i}`, name: `item-${i}`, path: `root/item-${i}`, state,
});
const piResult = (receipts: unknown[], isError = false, pad = 0) => ({
  content: [{ type: 'text', text: JSON.stringify({ receipts, pad: 'x'.repeat(pad) }) }],
  details: { execMcp: { isError, structuredContent: { receipts, totals: {}, pad: 'x'.repeat(pad) } } },
});
const refs = (prepared: PreparedContentBlock[]) => prepared
  .flatMap((p) => (p.block ? [p.block] : []))
  .filter((b) => b.semanticType === 'personal.delegation.refs');
const idsOf = (prepared: PreparedContentBlock[]) =>
  (refs(prepared)[0]?.storage as { value: { workerIds: string[] } } | undefined)?.value.workerIds;

test('Pi: ids survive an output that spills to artifact storage', () => {
  const receipts = Array.from({ length: 64 }, (_, i) => receipt(i));
  const prepared = preparePiToolOutput(piResult(receipts, false, 200_000), 'orchestration_delegate', 1, true);
  assert.ok(prepared.some((p) => p.artifact), 'output spilled');
  assert.ok(!prepared.some((p) => p.block?.semanticType === 'tool.output' && p.block.storage.kind === 'inline_json'));
  const block = refs(prepared)[0];
  assert.equal(block?.blockKey, 'delegation.refs');
  assert.equal(block?.storage.kind, 'inline_json');
  assert.equal(idsOf(prepared)?.length, 64);
  assert.deepEqual(Object.keys((block?.storage as { value: object }).value), ['workerIds']);
});

test('Pi: content text JSON fallback and Claude-shaped content both work', () => {
  const text = JSON.stringify({ receipts: [receipt(1), receipt(2, 'queued')] });
  assert.deepEqual(idsOf(preparePiToolOutput({ content: [{ type: 'text', text }] }, 'orchestration_delegate', 1, true)), ['w_1', 'w_2']);
  assert.deepEqual(delegationWorkerIds([{ type: 'text', text }]), ['w_1', 'w_2']);
  assert.deepEqual(delegationWorkerIds(text), ['w_1', 'w_2']);
});

test('Codex: universal projection carries ids from structuredContent and from content text', () => {
  const base = { type: 'mcpToolCall', id: 'm1', server: 'exec', tool: 'orchestration_delegate', status: 'completed' };
  const a = universalToolBlocks({ ...base, result: { structuredContent: { receipts: [receipt(1)] }, content: [] } }, 1);
  assert.deepEqual(idsOf(a), ['w_1']);
  const b = universalToolBlocks({ ...base, result: { content: [{ type: 'text', text: JSON.stringify({ receipts: [receipt(2)] }) }] } }, 1);
  assert.deepEqual(idsOf(b), ['w_2']);
  const big = universalToolBlocks({ ...base, result: { structuredContent: { receipts: [receipt(3)], pad: 'x'.repeat(200_000) } } }, 1);
  assert.ok(big.some((p) => p.artifact));
  assert.deepEqual(idsOf(big), ['w_3']);
});

test('invalid, duplicate, refused, errored and over-cap ids are dropped', () => {
  const receipts = [
    receipt(1), receipt(1), receipt(2, 'refused'), { workerId: '' }, { workerId: 'bad id/../x' },
    { workerId: 'a'.repeat(129) }, { workerId: 7 }, null, 'w_9', receipt(4, 'blocked'),
  ];
  assert.deepEqual(delegationWorkerIds(piResult(receipts)), ['w_1', 'w_4']);
  assert.deepEqual(delegationWorkerIds(piResult([receipt(1)], true)), []);
  const many = Array.from({ length: 100 }, (_, i) => receipt(i));
  assert.equal(delegationWorkerIds(piResult(many)).length, 64);
});

test('unknown, missing and non-string states fail closed', () => {
  const receipts = [
    receipt(1, 'running'), receipt(2, 'completed'), receipt(3, 'STARTING'), { workerId: 'w_4' },
    { workerId: 'w_5', state: 7 }, receipt(6, 'queued'),
  ];
  assert.deepEqual(delegationWorkerIds(piResult(receipts)), ['w_6']);
});

test('an outer or text-level isError rejects receipts at every depth', () => {
  const nested = { receipts: [receipt(1)] };
  assert.deepEqual(delegationWorkerIds({ isError: true, result: { structuredContent: nested } }), []);
  assert.deepEqual(delegationWorkerIds({ is_error: true, result: { content: [{ type: 'text', text: JSON.stringify(nested) }] } }), []);
  const text = JSON.stringify({ isError: true, receipts: [receipt(1)] });
  assert.deepEqual(delegationWorkerIds({ content: [{ type: 'text', text }] }), []);
  assert.deepEqual(delegationWorkerIds([{ type: 'text', text }]), []);
  assert.deepEqual(delegationWorkerIds({ isError: false, result: { structuredContent: nested } }), ['w_1']);
});

test('only the first 64 receipts are scanned', () => {
  const junk = Array.from({ length: 1_000_000 }, () => null);
  assert.deepEqual(delegationWorkerIds(piResult([...junk.slice(0, 64), receipt(1)])), []);
  assert.deepEqual(delegationWorkerIds(piResult([receipt(1), ...junk])), ['w_1']);
});

test('block identity is stable across revisions and absent before a result exists', () => {
  const r0 = preparePiToolOutput(piResult([receipt(1)]), 'orchestration_delegate', 0, true);
  const r1 = preparePiToolOutput(piResult([receipt(1)]), 'orchestration_delegate', 1, true);
  assert.equal(refs(r0)[0]?.blockKey, refs(r1)[0]?.blockKey);
  assert.equal(refs(r0)[0]?.ordinal, refs(r1)[0]?.ordinal);
  assert.equal(refs(r1)[0]?.revision, 1);
  const started = universalToolBlocks({ type: 'mcpToolCall', id: 'm', tool: 'orchestration_delegate', arguments: { items: [] } }, 0);
  assert.equal(refs(started).length, 0);
  assert.equal(inlinePreparedBlocks('tool/x', r1).filter((b) => b.semanticType === 'personal.delegation.refs').length, 1);
});

test('other tools never produce a refs block, even with receipt-shaped output', () => {
  assert.equal(refs(preparePiToolOutput(piResult([receipt(1)]), 'orchestration_status', 1, true)).length, 0);
  assert.equal(refs(preparePiToolOutput(piResult([receipt(1)]), 'bash', 1, true)).length, 0);
  assert.equal(refs(universalToolBlocks({ type: 'mcpToolCall', id: 'm', tool: 'read_wiki', result: { structuredContent: { receipts: [receipt(1)] } } }, 1)).length, 0);
});
