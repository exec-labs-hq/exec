/**
 * Safety limits for the delegate model's function calls (feature: exec-live): outputs fit the
 * host's byte cap as valid JSON, argument streams are bounded before anything is kept or handed
 * on, and a lesson that will not finish is reported aborted exactly once.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolCalls, type ToolRunner } from '../src/voice/live/ToolCalls.js';
import { MAX_PENDING_BATCHES, MAX_CALL_ARG_BYTES, MAX_LESSON_STEPS, MAX_OPEN_STREAMS } from '../src/voice/live/toolBounds.js';
import { MAX_OUTPUT_BYTES, escapedBytes } from '../src/voice/live/toolOutput.js';
import type { LiveEvent } from '../src/voice/live/protocol.js';

const tick = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function setup(run: ToolRunner['run'] = async () => ({ ok: true }), timeoutMs?: number) {
  const sent: string[] = [];
  const steps: Array<[string, number]> = [];
  const aborted: string[] = [];
  const calls = new ToolCalls(
    { sendToolOutput: (id, out) => sent.push(`${id}|${out}`), continueDelegate: () => sent.push('continue') },
    { run, lessonStep: (id, index) => steps.push([id, index]), lessonAborted: (id) => aborted.push(id) },
    timeoutMs,
  );
  return { calls, sent, steps, aborted };
}

const started = (itemId: string, callId: string, name: string): LiveEvent => ({ type: 'tool_started', delegationId: 'd', itemId, callId, name });
const args = (itemId: string, delta: string): LiveEvent => ({ type: 'tool_args', itemId, delta });
const done = (itemId: string, callId: string, name: string, raw: string): LiveEvent =>
  ({ type: 'tool_call', delegationId: 'd', itemId, callId, name, arguments: raw });
const ended: LiveEvent = { type: 'delegate_ended', delegationId: 'd', status: 'completed' };
const step = (n: number): string => JSON.stringify({ id: `s${n}`, say: 'x' });

test('a huge or escape-heavy output is cut to valid JSON within the byte cap, never inside a character', async () => {
  for (const unit of ['a', '"', '\n', '日', '😀', '\u0001']) {
    const { calls, sent } = setup(async () => ({ text: unit.repeat(30_000) }));
    calls.handle(started('i', 'c', 'read_file'));
    calls.handle(done('i', 'c', 'read_file', '{}'));
    calls.handle(ended);
    await calls.whenIdle();
    const output = (sent[0] as string).slice(2);
    assert.ok(escapedBytes(output) <= MAX_OUTPUT_BYTES, `${JSON.stringify(unit)} fits`);
    const parsed = JSON.parse(output) as { truncated: boolean; preview: string };
    assert.equal(parsed.truncated, true);
    assert.ok(!parsed.preview.includes('\ufffd'));
    assert.equal(Buffer.from(output).toString('utf8'), output);
  }
});

test('an output within the cap is passed on untouched', async () => {
  const { calls, sent } = setup(async () => ({ text: '日'.repeat(100) }));
  calls.handle(started('i', 'c', 'read_file'));
  calls.handle(done('i', 'c', 'read_file', '{}'));
  calls.handle(ended);
  await calls.whenIdle();
  assert.equal(sent[0], `c|${JSON.stringify({ text: '日'.repeat(100) })}`);
});

test('a stream over its byte budget stops being kept, aborts the lesson once and is answered failed once', async () => {
  const { calls, sent, aborted } = setup();
  calls.handle(started('i', 'c', 'explain'));
  calls.handle(args('i', `{"steps":[${step(0)},`));
  calls.handle(args('i', 'x'.repeat(MAX_CALL_ARG_BYTES + 1)));
  calls.handle(args('i', `${step(1)}]}`));
  calls.handle(done('i', 'c', 'explain', `{"steps":[${step(0)},${step(1)}]}`));
  calls.handle(ended);
  await calls.whenIdle();
  assert.deepEqual(aborted, ['c']);
  assert.equal(sent.filter((line) => line.startsWith('c|')).length, 1);
  assert.match(sent[0] as string, /"ok":false/);
});

test('a lesson with more than the step limit is cut off before the extra step is handed on', async () => {
  const { calls, steps, aborted, sent } = setup();
  calls.handle(started('i', 'c', 'explain'));
  const body = Array.from({ length: MAX_LESSON_STEPS + 3 }, (_, n) => step(n)).join(',');
  calls.handle(args('i', `{"steps":[${body}]}`));
  assert.equal(steps.length, MAX_LESSON_STEPS);
  calls.handle(done('i', 'c', 'explain', `{"steps":[${body}]}`));
  calls.handle(ended);
  await calls.whenIdle();
  assert.equal(steps.length, MAX_LESSON_STEPS);
  assert.deepEqual(aborted, ['c']);
  assert.match(sent[0] as string, /too many steps/);
});

test('calls past the open-stream limit are answered failed and never run', async () => {
  let ran = 0;
  const { calls, sent } = setup(async () => ({ ok: (ran += 1) > 0 }));
  for (let n = 0; n <= MAX_OPEN_STREAMS; n += 1) calls.handle(started(`i${n}`, `c${n}`, 'x'));
  calls.handle(done(`i${MAX_OPEN_STREAMS}`, `c${MAX_OPEN_STREAMS}`, 'x', '{}'));
  calls.handle(ended);
  await calls.whenIdle();
  assert.equal(ran, 0);
  assert.match(sent[0] as string, /Too many calls/);
});

test('an invalid final JSON after streamed steps aborts the lesson once', async () => {
  const { calls, aborted } = setup();
  calls.handle(started('i', 'c', 'explain'));
  calls.handle(args('i', `{"steps":[${step(0)}`));
  calls.handle(done('i', 'c', 'explain', '{"steps":[broken'));
  calls.handle(ended);
  await calls.whenIdle();
  assert.deepEqual(aborted, ['c']);
});

test('a lesson that times out is aborted once, and a finished lesson is not', async () => {
  const slow = setup(() => new Promise(() => {}), 20);
  slow.calls.handle(started('i', 'c', 'explain'));
  slow.calls.handle(args('i', `{"steps":[${step(0)}]}`));
  slow.calls.handle(done('i', 'c', 'explain', `{"steps":[${step(0)}]}`));
  slow.calls.handle(ended);
  await slow.calls.whenIdle();
  assert.deepEqual(slow.aborted, ['c']);
  const fine = setup();
  fine.calls.handle(started('i', 'c', 'explain'));
  fine.calls.handle(args('i', `{"steps":[${step(0)}]}`));
  fine.calls.handle(done('i', 'c', 'explain', `{"steps":[${step(0)}]}`));
  fine.calls.handle(ended);
  await fine.calls.whenIdle();
  assert.deepEqual(fine.aborted, []);
});

test('hanging up aborts a lesson still being written, once, and sends nothing', async () => {
  const { calls, sent, aborted } = setup();
  calls.handle(started('i', 'c', 'explain'));
  calls.handle(args('i', `{"steps":[${step(0)}`));
  calls.cancelAll();
  calls.cancelAll();
  await tick();
  assert.deepEqual(aborted, ['c']);
  assert.deepEqual(sent, []);
});


test('final arguments without deltas still obey the UTF-8 byte budget', async () => {
  let ran = 0;
  const { calls, sent } = setup(async () => { ran += 1; return { ok: true }; });
  const raw = JSON.stringify({ text: '日'.repeat(Math.floor(MAX_CALL_ARG_BYTES / 3) + 1) });
  assert.ok(raw.length < MAX_CALL_ARG_BYTES && Buffer.byteLength(raw) > MAX_CALL_ARG_BYTES);
  calls.handle(done('i', 'c', 'read_file', raw));
  calls.handle(ended);
  await calls.whenIdle();
  assert.equal(ran, 0, 'oversize final arguments never reach the runner');
  assert.match(sent[0] as string, /arguments were too large/);
});

test('a rejected runner aborts its streamed lesson exactly once and answers safely', async () => {
  const { calls, sent, aborted } = setup(async () => { throw new Error('private provider failure'); });
  calls.handle(started('i', 'c', 'explain'));
  calls.handle(args('i', `{"steps":[${step(0)}]}`));
  calls.handle(done('i', 'c', 'explain', `{"steps":[${step(0)}]}`));
  calls.handle(ended);
  await calls.whenIdle();
  calls.cancelAll();
  assert.deepEqual(aborted, ['c']);
  assert.equal(sent.filter((line) => line.startsWith('c|')).length, 1);
  assert.match(sent[0] as string, /"ok":false/);
  assert.ok(!sent.join('').includes('private provider failure'));
});

test('a runner failure result also aborts the streamed lesson once', async () => {
  const { calls, aborted } = setup(async () => ({ ok: false, error: 'unavailable' }));
  calls.handle(started('i', 'c', 'explain'));
  calls.handle(args('i', `{"steps":[${step(0)}]}`));
  calls.handle(done('i', 'c', 'explain', `{"steps":[${step(0)}]}`));
  calls.handle(ended);
  await calls.whenIdle();
  calls.cancelAll();
  assert.deepEqual(aborted, ['c']);
});

test('a streamed lesson stops before step 41, matching the native lesson limit', async () => {
  const { calls, steps, aborted } = setup();
  calls.handle(started('i', 'c', 'explain'));
  calls.handle(args('i', `{"steps":[${Array.from({ length: 41 }, (_, n) => step(n)).join(',')}]}`));
  assert.equal(steps.length, 40);
  assert.deepEqual(aborted, ['c']);
  calls.cancelAll();
});

test('unfinished delegations cannot create unbounded concurrent runner batches', async () => {
  let ran = 0;
  const { calls, sent } = setup(() => { ran += 1; return new Promise(() => {}); }, 20);
  for (let n = 0; n <= MAX_PENDING_BATCHES; n += 1) {
    calls.handle({ ...done(`i${n}`, `c${n}`, 'read_file', '{}'), delegationId: `d${n}` } as LiveEvent);
  }
  assert.equal(ran, MAX_PENDING_BATCHES, 'the global batch budget bounds admitted work');
  assert.match(sent[0] as string, /Too many calls/);
  calls.cancelAll();
  await calls.whenIdle();
});


test('a mismatched final call identity aborts the original streamed lesson', async () => {
  let ran = 0;
  const { calls, aborted, sent } = setup(async () => { ran += 1; return { ok: true }; });
  calls.handle(started('i', 'original', 'explain'));
  calls.handle(args('i', `{"steps":[${step(0)}]}`));
  calls.handle(done('i', 'replacement', 'read_file', '{}'));
  calls.handle(ended);
  await calls.whenIdle();
  assert.equal(ran, 0);
  assert.deepEqual(aborted, ['original']);
  assert.match(sent[0] as string, /"ok":false/);
});
