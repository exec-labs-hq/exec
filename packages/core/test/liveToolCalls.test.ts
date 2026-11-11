/**
 * The rules for the delegate model's function calls (feature: exec-live): each call is answered once,
 * all answers of a run go together followed by one "continue", lessons stream, and hanging up is final.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolCalls, type ToolInvocation, type ToolRunner } from '../src/voice/live/ToolCalls.js';
import type { LiveEvent } from '../src/voice/live/protocol.js';

const tick = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function setup(run: ToolRunner['run'] = async () => ({ ok: true }), timeoutMs?: number) {
  const sent: string[] = [];
  const steps: Array<[string, number, string | null, unknown]> = [];
  const calls = new ToolCalls(
    { sendToolOutput: (id, out) => sent.push(`out:${id}:${out}`), continueDelegate: () => sent.push('continue') },
    { run, lessonStep: (id, index, title, step) => steps.push([id, index, title, step]) },
    timeoutMs,
  );
  return { calls, sent, steps };
}

const started = (itemId: string, callId: string, name: string): LiveEvent => ({ type: 'tool_started', delegationId: 'd', itemId, callId, name });
const done = (itemId: string, callId: string, name: string, args: unknown): LiveEvent =>
  ({ type: 'tool_call', delegationId: 'd', itemId, callId, name, arguments: JSON.stringify(args) });
const ended: LiveEvent = { type: 'delegate_ended', delegationId: 'd', status: 'completed' };

test('answers go to the model together, once the run has ended, followed by one continue', async () => {
  const { calls, sent } = setup(async (call) => ({ ran: call.name }));
  calls.handle(started('i1', 'c1', 'switch_project'));
  calls.handle(done('i1', 'c1', 'switch_project', { project: 'exec' }));
  calls.handle(started('i2', 'c2', 'list_options'));
  calls.handle(done('i2', 'c2', 'list_options', {}));
  await tick();
  assert.deepEqual(sent, [], 'nothing is sent while the run is still going');
  calls.handle(ended);
  await calls.whenIdle();
  assert.deepEqual(sent, ['out:c1:{"ran":"switch_project"}', 'out:c2:{"ran":"list_options"}', 'continue']);
});

test('a slow function holds the answers back until it finishes', async () => {
  let release: () => void = () => undefined;
  const { calls, sent } = setup(() => new Promise((resolve) => { release = () => resolve({ late: true }); }));
  calls.handle(done('i1', 'c1', 'list_options', {}));
  calls.handle(ended);
  await tick();
  assert.deepEqual(sent, []);
  release();
  await tick();
  assert.deepEqual(sent, ['out:c1:{"late":true}', 'continue']);
});

test('a run with no calls sends nothing at all', async () => {
  const { calls, sent } = setup();
  calls.handle(ended);
  await tick();
  assert.deepEqual(sent, []);
});

test('a function that throws, or never answers, is still answered, and the reason is not passed on', async () => {
  const boom = setup(async () => { throw new Error('secret path /Users/x'); });
  boom.calls.handle(done('i1', 'c1', 'list_options', {}));
  boom.calls.handle(ended);
  await boom.calls.whenIdle();
  assert.deepEqual(boom.sent, ['out:c1:{"ok":false,"error":"That did not work."}', 'continue']);

  const slow = setup(() => new Promise(() => undefined), 30);
  slow.calls.handle(done('i1', 'c1', 'list_options', {}));
  slow.calls.handle(ended);
  await tick(80);
  assert.deepEqual(slow.sent, ['out:c1:{"ok":false,"error":"That took too long."}', 'continue']);
});

test('arguments that are not an object are refused to the model, not run', async () => {
  const seen: ToolInvocation[] = [];
  const { calls, sent } = setup(async (call) => { seen.push(call); return {}; });
  calls.handle({ type: 'tool_call', delegationId: 'd', itemId: 'i1', callId: 'c1', name: 'list_options', arguments: '[1,2]' });
  calls.handle(ended);
  await calls.whenIdle();
  assert.equal(seen.length, 0);
  assert.deepEqual(sent, ['out:c1:{"ok":false,"error":"The arguments were not valid JSON."}', 'continue']);
});

test('a lesson hands each step on as it is written, and the call itself carries no steps', async () => {
  const seen: ToolInvocation[] = [];
  const { calls, sent, steps } = setup(async (call) => { seen.push(call); return { ok: true }; });
  const lesson = JSON.stringify({
    title: 'for loops',
    steps: [{ id: 'a', say: 'One.', anchor: { type: 'board' }, ops: [] }, { id: 'b', say: 'Two.', anchor: { type: 'board' }, ops: [] }],
  });
  calls.handle(started('i1', 'c1', 'explain'));
  const cut = lesson.indexOf('{"id":"b"');
  calls.handle({ type: 'tool_args', itemId: 'i1', delta: lesson.slice(0, cut) });
  assert.deepEqual(steps.map((s) => [s[1], s[2]]), [[0, 'for loops']], 'the first step plays before the second is written');
  calls.handle({ type: 'tool_args', itemId: 'i1', delta: lesson.slice(cut) });
  assert.deepEqual(steps.map((s) => s[1]), [0, 1]);
  calls.handle({ type: 'tool_call', delegationId: 'd', itemId: 'i1', callId: 'c1', name: 'explain', arguments: lesson });
  calls.handle(ended);
  await calls.whenIdle();
  assert.deepEqual(steps.map((s) => s[1]), [0, 1], 'no step is handed on twice');
  assert.deepEqual(seen[0]!.args, { title: 'for loops', stepCount: 2 });
  assert.deepEqual(sent, ['out:c1:{"ok":true}', 'continue'], 'a playing lesson still resumes its provider run after the tool output');
});

test('a refused lesson still continues the delegate so the model can explain the failure', async () => {
  const { calls, sent } = setup(async () => ({ ok: false, error: 'The lesson could not be drawn.' }));
  const lesson = { title: 't', steps: [{ id: 'a', say: 'One.', anchor: { type: 'board' }, ops: [] }] };
  calls.handle(done('i1', 'c1', 'explain', lesson));
  calls.handle(ended);
  await calls.whenIdle();
  assert.deepEqual(sent, ['out:c1:{"ok":false,"error":"The lesson could not be drawn."}', 'continue']);
});

test('steps that never streamed are still handed on when the call finishes', async () => {
  const { calls, steps } = setup();
  const lesson = { title: 't', steps: [{ id: 'a', say: 'One.', anchor: { type: 'board' }, ops: [] }] };
  calls.handle(done('i1', 'c1', 'explain', lesson));
  calls.handle(ended);
  await calls.whenIdle();
  assert.deepEqual(steps.map((s) => [s[0], s[1], s[2]]), [['c1', 0, 't']]);
});

test('a step that is not an object is skipped, and no other step is handed on twice because of it', async () => {
  const { calls, steps } = setup();
  const a = { id: 'a', say: 'One.', anchor: { type: 'board' }, ops: [] };
  const b = { id: 'b', say: 'Two.', anchor: { type: 'board' }, ops: [] };
  const lesson = JSON.stringify({ title: 't', steps: [7, a, 'oops', b] });
  calls.handle(started('i1', 'c1', 'explain'));
  calls.handle({ type: 'tool_args', itemId: 'i1', delta: lesson.slice(0, lesson.indexOf('"oops"')) });
  calls.handle({ type: 'tool_call', delegationId: 'd', itemId: 'i1', callId: 'c1', name: 'explain', arguments: lesson });
  calls.handle(ended);
  await calls.whenIdle();
  assert.deepEqual(steps.map((s) => [s[1], (s[3] as { id: string }).id]), [[0, 'a'], [1, 'b']]);
});

test('after hanging up nothing is run and nothing is sent', async () => {
  const { calls, sent } = setup();
  calls.handle(done('i1', 'c1', 'list_options', {}));
  calls.cancelAll();
  calls.handle(ended);
  calls.handle(done('i2', 'c2', 'list_options', {}));
  await tick(20);
  assert.deepEqual(sent, []);
});
