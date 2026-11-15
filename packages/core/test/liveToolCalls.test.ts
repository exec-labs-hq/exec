/**
 * The rules for the delegate model's function calls (feature: exec-live): each call is answered once,
 * all answers of a run go together followed by one "continue", and hanging up is final.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolCalls, type ToolInvocation, type ToolRunner } from '../src/voice/live/ToolCalls.js';
import type { LiveEvent } from '../src/voice/live/protocol.js';

const tick = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function setup(run: ToolRunner['run'] = async () => ({ ok: true }), timeoutMs?: number) {
  const sent: string[] = [];
  const calls = new ToolCalls(
    { sendToolOutput: (id, out) => sent.push(`out:${id}:${out}`), continueDelegate: () => sent.push('continue') },
    { run },
    timeoutMs,
  );
  return { calls, sent };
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

test('a function that reports failure still continues the delegate so the model can say why', async () => {
  const { calls, sent } = setup(async () => ({ ok: false, error: 'Nothing is open.' }));
  calls.handle(done('i1', 'c1', 'open', { screen: 'latest_task' }));
  calls.handle(ended);
  await calls.whenIdle();
  assert.deepEqual(sent, ['out:c1:{"ok":false,"error":"Nothing is open."}', 'continue']);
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
