import { expect, test } from 'vitest';
import type { PersonalResource } from '../../../orchestration/public.js';
import { claimedWorkerIds } from '../personal-delegation-refs.js';
import { personalLiveTails } from '../personal-live-tail.js';
import { projectPersonalContent } from '../personal-projection.js';
import { serializePersonalContent } from '../personal-serialize.js';
import type { PersonalContent, PersonalWork } from '../personal-types.js';
import { SECRET, item, piDelegate, run, spilledDelegate, worker } from './personal-fixtures.js';

const root = worker('root', null);
const kinds = (content: PersonalContent[]) => content.map((entry) => entry.kind === 'message' ? `m:${entry.id}`
  : entry.kind === 'work' ? `w:${entry.id}:${entry.rows.map((row) => row.workerId).join(',')}` : `d:${entry.id}`);

test('a delegate result anchors its workers at its own ledger position, never at the bottom', () => {
  const items = [item('u1', 1, 'user_message', 'Compare these'), piDelegate('call-1', 2, ['w_a', 'w_b']),
    item('a1', 3, 'assistant_message', 'Started.'), item('u2', 4, 'user_message', 'Thanks')];
  const content = projectPersonalContent(items, { conversationId: 'chat',
    run: run([root, worker('w_a', 'root'), worker('w_b', 'root')]) });
  expect(kinds(content)).toEqual(['m:u1', 'w:call-1:w_a,w_b', 'm:a1', 'm:u2']);
  expect(JSON.stringify(content)).not.toContain(SECRET);
});

test('queued presentation ids normalize to the canonical id and a replay keeps the earliest anchor', () => {
  const items = [piDelegate('first', 1, ['w_a']), item('a', 2, 'assistant_message', 'ok'), piDelegate('replay', 3, ['w_a'])];
  const content = projectPersonalContent(items, { conversationId: 'chat',
    run: run([root, worker('queued_w_a', 'root', { liveness: 'queued' })]) });
  expect(kinds(content)).toEqual(['w:first:w_a', 'm:a']);
  const row = (content[0] as PersonalWork).rows[0]!;
  expect(row.presentationId).toBe('queued_w_a');
  expect(row.label).toBe('Queued');
});

test('a worker present as both queued and started renders once as the started worker', () => {
  const content = projectPersonalContent([piDelegate('c', 1, ['w_a'])], { conversationId: 'chat',
    run: run([root, worker('queued_w_a', 'root', { liveness: 'queued' }), worker('w_a', 'root')]) });
  const rows = (content[0] as PersonalWork).rows;
  expect(rows.map((r) => r.presentationId)).toEqual(['w_a']);
});

test('artifact-spilled output is anchored through the dedicated refs block', () => {
  const content = projectPersonalContent([item('u', 1, 'user_message', 'go'), spilledDelegate('c', 2, ['w_a'])],
    { conversationId: 'chat', run: run([root, worker('w_a', 'root')]) });
  expect(kinds(content)).toEqual(['m:u', 'w:c:w_a']);
});

test('foreign, nested, unowned and errored claims never anchor or leak', () => {
  const foreign = projectPersonalContent([piDelegate('c', 1, ['w_other', 'w_deep', 'w_ok']), piDelegate('e', 2, ['w_err'], { isError: true })],
    { conversationId: 'chat', run: run([root, worker('w_a', 'root'), worker('w_deep', 'w_a'), worker('w_ok', 'root'), worker('w_err', 'root')]) });
  // Unclaimed root children wait in the pending group, with w_deep nested under its parent, not anchored by a claim.
  expect(kinds(foreign)).toEqual(['w:c:w_ok', 'w:pending:w_a,w_deep,w_err']);
  expect(JSON.stringify(foreign)).not.toContain('w_other');
  expect(projectPersonalContent([piDelegate('c', 1, ['w_a'])], { conversationId: 'another', run: run([root, worker('w_a', 'root')]) })).toEqual([]);
  expect(projectPersonalContent([piDelegate('c', 1, ['w_a'])], { run: run([root, worker('w_a', 'root')]) })).toEqual([]);
});

test('children render under their parent in native order and a pending group never repeats an anchored worker', () => {
  const content = projectPersonalContent([piDelegate('c', 1, ['w_a'])], { conversationId: 'chat',
    run: run([root, worker('w_new', 'root', { liveness: 'queued' }), worker('w_a', 'root'), worker('w_a2', 'w_a'), worker('w_a1', 'w_a'), worker('w_a11', 'w_a1')]) });
  expect(kinds(content)).toEqual(['w:c:w_a,w_a2,w_a1,w_a11', 'w:pending:w_new']);
  expect((content[0] as PersonalWork).rows.map((r) => r.depth)).toEqual([0, 1, 1, 2]);
});

test('finished unanchored work waits for older history instead of appearing at the bottom', () => {
  const finished = worker('w_old', 'root', { liveness: 'ready' });
  const withOlder = projectPersonalContent([item('u', 5, 'user_message', 'hi')], { conversationId: 'chat', hasOlder: true, run: run([root, finished]) });
  expect(kinds(withOlder)).toEqual(['m:u']);
  const complete = projectPersonalContent([item('u', 5, 'user_message', 'hi')], { conversationId: 'chat', run: run([root, finished]) });
  expect(kinds(complete)).toEqual(['m:u', 'w:pending:w_old']);
});

test('anchors order by ledger sequence, not array order or timestamps', () => {
  const late = { ...piDelegate('late', 9, ['w_b']), createdAt: 1 };
  const early = { ...piDelegate('early', 2, ['w_a']), createdAt: 99 };
  const content = projectPersonalContent([late, item('m', 5, 'assistant_message', 'mid'), early],
    { conversationId: 'chat', run: run([root, worker('w_a', 'root'), worker('w_b', 'root')]) });
  expect(kinds(content)).toEqual(['w:early:w_a', 'm:m', 'w:late:w_b']);
});

test('serialization uses closed friendly copy and no tool or worker chatter', () => {
  const ready = worker('w_a', 'root', { liveness: 'ready', title: 'Comparison', generation: 2, latestReportSource: 'explicit',
    personalReceipt: { generation: 2, reportRevision: 1, source: 'explicit', status: 'ready', declaredArtifacts: 1, resolvedArtifacts: 1,
      resources: [{ resourceId: 'res-1', kind: 'artifact', title: 'Product comparison', version: 'v1', state: 'saved' }] } });
  const items = [item('u', 1, 'user_message', 'Compare'), piDelegate('c', 2, ['w_a']), item('r', 3, 'activity', SECRET),
    item('a', 4, 'assistant_message', '```json\n{"ok":true}\n```')];
  const text = serializePersonalContent(projectPersonalContent(items, { conversationId: 'chat', run: run([root, ready]) }));
  expect(text).toBe('Compare\n\nWork: Comparison - Ready\nResult: Product comparison (Artifact, Saved)\n\n```json\n{"ok":true}\n```');
});

test('the Task inventory renders once outside workers and deduplicates by resource id', () => {
  const resource = (resourceId: string): PersonalResource => ({ resourceId, kind: 'canvas', title: `T ${resourceId}`, version: 'v1', state: 'draft' });
  const declared = worker('w_a', 'root', { liveness: 'ready', generation: 1,
    personalReceipt: { generation: 1, reportRevision: 2, source: 'explicit', status: 'ready', declaredArtifacts: 1, resolvedArtifacts: 1, resources: [resource('r1')] } });
  const base = run([root, declared]);
  const content = projectPersonalContent([piDelegate('c', 1, ['w_a'])], { conversationId: 'chat',
    run: { ...base, personalResources: [resource('r1'), resource('r2'), resource('r2'), resource('')] } });
  const nested = (content[0] as PersonalWork).rows[0]!.results;
  expect(nested.map((r) => [r.resource.resourceId, r.workerId, r.generation, r.reportRevision])).toEqual([['r1', 'w_a', 1, 2]]);
  const inventory = content.filter((entry) => entry.kind === 'result');
  expect(inventory.map((r) => r.kind === 'result' && [r.resource.resourceId, r.workerId])).toEqual([['r2', null]]);
  expect(serializePersonalContent(content)).toContain('Result: T r2 (Canvas, Draft)');
});

test('a stopped worker keeps resolved partial results and missing names, with plain cause copy', () => {
  const stopped = worker('w_a', 'root', { liveness: 'failed', failureCode: 'rate_limited', generation: 3,
    personalReceipt: { generation: 3, reportRevision: 1, source: 'fallback', status: 'finished_without_report', declaredArtifacts: 2, resolvedArtifacts: 1,
      resources: [{ resourceId: 'r1', kind: 'file', title: 'Slides', version: 'v1', state: 'draft' }], missingArtifacts: ['Appendix'] } });
  const [group] = projectPersonalContent([piDelegate('c', 1, ['w_a'])], { conversationId: 'chat', run: run([root, stopped]) }) as PersonalWork[];
  const only = group!.rows[0]!;
  expect(only.results).toHaveLength(1);
  expect(only.missing).toEqual(['Appendix']);
  expect(only.cause).toBe('This agent reached its usage limit for now.');
  expect(only.canRetry).toBe(true);
});

test('only a real orchestration_delegate call can anchor, by label or tool identity, and never when it failed', () => {
  const other = { ...spilledDelegate('o', 1, ['w_a']), payloadJson: JSON.stringify({ itemId: 'o', label: 'shell_command', status: 'completed' }) };
  const failed = { ...spilledDelegate('f', 2, ['w_a']), payloadJson: JSON.stringify({ itemId: 'f', label: 'orchestration_delegate', status: 'failed' }) };
  const identified = { ...spilledDelegate('i', 3, ['w_a']), payloadJson: JSON.stringify({ itemId: 'i', label: 'Tool call', status: 'completed' }),
    contentBlocks: [...spilledDelegate('i', 3, ['w_a']).contentBlocks, { ...spilledDelegate('i', 3, []).contentBlocks[0]!, id: 'ident', blockKey: 'tool',
      semanticType: 'tool.identity', storage: { kind: 'inline_json' as const, value: { tool: 'orchestration_delegate', server: 'exec' } } }] };
  const kindOf = (...items: ReturnType<typeof item>[]) => kinds(projectPersonalContent(items,
    { conversationId: 'chat', run: run([root, worker('w_a', 'root', { liveness: 'ready' })]), hasOlder: true }));
  expect(kindOf(other)).toEqual([]);
  expect(kindOf(failed)).toEqual([]);
  expect(kindOf(identified)).toEqual(['w:i:w_a']);
});

test('legacy receipt scans are bounded to 64 before any processing', () => {
  const junk = Array.from({ length: 200 }, () => ({ workerId: '', state: 'queued' }));
  const many = Array.from({ length: 100 }, (_, i) => ({ workerId: `w_${i}`, state: 'queued' }));
  const wrap = (receipts: unknown[]) => ({ ...piDelegate('c', 1, []), contentBlocks: [{ ...piDelegate('c', 1, []).contentBlocks[1]!,
    storage: { kind: 'inline_json' as const, value: { details: { execMcp: { isError: false, structuredContent: { receipts } } } } } }] });
  expect(claimedWorkerIds(wrap([...junk, ...many]))).toEqual([]);
  const ids = claimedWorkerIds(wrap(many));
  expect(ids).toHaveLength(64);
  expect(ids).not.toContain('w_64');
  let reads = 0;
  const counted = many.map((r) => new Proxy(r, { get(target, key) { reads += 1; return Reflect.get(target, key); } }));
  claimedWorkerIds(wrap(counted));
  expect(reads).toBeLessThanOrEqual(64 * 3);
});

const tail = (over: Record<string, unknown> = {}) => ({ conversationId: 'chat', execTurnId: 'turn', itemId: 'live', text: 'Streaming answer', ...over });

test('live tails are fail-closed: only positively answer-shaped text from this chat and an unknown item survives', () => {
  const items = [item('act', 1, 'activity', null, { payloadJson: JSON.stringify({ itemId: 'tool-1' }) }), item('inj', 2, 'user_message', 'x', { contentOrigin: 'system_generated' })];
  const shown = personalLiveTails([tail(), tail({ itemId: 'tool-1', text: SECRET }), tail({ itemId: 'inj', text: SECRET }), tail({ itemId: 'r', reasoning: true, text: SECRET }),
    tail({ itemId: 'r2', reasoning: false, text: SECRET }), tail({ itemId: 'x', conversationId: 'worker', text: SECRET }), tail({ itemId: '', text: SECRET }),
    tail({ itemId: 'y', execTurnId: '', text: SECRET }), tail({ itemId: 'z', text: '' })], items, 'chat');
  expect(shown.map((t) => t.itemId)).toEqual(['live']);
  expect(JSON.stringify(shown)).not.toContain(SECRET);
});

test('an assistant reply carries the key its live tail uses, so interactive views keep their state when it settles', () => {
  const reply = item('a1', 2, 'assistant_message', 'Plan', { turnId: 'turn-9', payloadJson: JSON.stringify({ itemId: 'msg_7' }) });
  const [message] = projectPersonalContent([reply], { conversationId: 'chat' });
  expect(message).toMatchObject({ kind: 'message', viewKey: 'turn-9:msg_7' });
  const [orphan] = projectPersonalContent([item('a2', 3, 'assistant_message', 'Plan', { turnId: null })], { conversationId: 'chat' });
  expect(orphan).not.toHaveProperty('viewKey');
});

test('a failed turn with no reply or error item emits one fallback error after its prompt, without duplicating explicit errors', () => {
  const silentTurn = {
    id: 't1', userItemId: 'u1', ordinal: 1, lifecycleState: 'settled' as const, terminalState: 'failed' as const,
    terminalAssistantContract: 'required' as const, outputDisposition: 'missing' as const,
    integrityState: null, integrityCode: null, integrityCategory: null, integrityEventId: null,
    integrityDetail: null, settledAt: 10, completedAt: 10,
  };
  const explicitTurn = { ...silentTurn, id: 't2', userItemId: 'u2', ordinal: 2 };
  const items = [
    item('u1', 1, 'user_message', 'First try', { turnId: 't1' }),
    item('u2', 2, 'user_message', 'Second try', { turnId: 't2' }),
    item('e2', 3, 'error', 'Sign in to Muse Code, then try again.', { turnId: 't2' }),
  ];
  const projected = projectPersonalContent(items, { conversationId: 'chat', turns: [silentTurn, explicitTurn] });
  expect(projected.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
    'message:u1',
    'error:turn-error:t1',
    'message:u2',
    'error:e2',
  ]);
});
