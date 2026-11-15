/**
 * Safety limits for the delegate model's function calls (feature: exec-live): outputs fit the
 * host's byte cap as valid JSON, and argument streams are bounded before anything is kept or run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolCalls, type ToolRunner } from '../src/voice/live/ToolCalls.js';
import { MAX_PENDING_BATCHES, MAX_CALL_ARG_BYTES, MAX_OPEN_STREAMS } from '../src/voice/live/toolBounds.js';
import { MAX_OUTPUT_BYTES, escapedBytes } from '../src/voice/live/toolOutput.js';
import type { LiveEvent } from '../src/voice/live/protocol.js';

const tick = (ms = 10) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function setup(run: ToolRunner['run'] = async () => ({ ok: true }), timeoutMs?: number) {
  const sent: string[] = [];
  const calls = new ToolCalls(
    { sendToolOutput: (id, out) => sent.push(`${id}|${out}`), continueDelegate: () => sent.push('continue') },
    { run },
    timeoutMs,
  );
  return { calls, sent };
}

const started = (itemId: string, callId: string, name: string): LiveEvent => ({ type: 'tool_started', delegationId: 'd', itemId, callId, name });
const args = (itemId: string, delta: string): LiveEvent => ({ type: 'tool_args', itemId, delta });
const done = (itemId: string, callId: string, name: string, raw: string): LiveEvent =>
  ({ type: 'tool_call', delegationId: 'd', itemId, callId, name, arguments: raw });
const ended: LiveEvent = { type: 'delegate_ended', delegationId: 'd', status: 'completed' };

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

test('a stream over its byte budget stops being kept, never runs and is answered failed once', async () => {
  let ran = 0;
  const { calls, sent } = setup(async () => { ran += 1; return { ok: true }; });
  calls.handle(started('i', 'c', 'read_file'));
  calls.handle(args('i', '{"text":"'));
  calls.handle(args('i', 'x'.repeat(MAX_CALL_ARG_BYTES + 1)));
  calls.handle(args('i', '"}'));
  calls.handle(done('i', 'c', 'read_file', '{"text":"x"}'));
  calls.handle(ended);
  await calls.whenIdle();
  assert.equal(ran, 0);
  assert.equal(sent.filter((line) => line.startsWith('c|')).length, 1);
  assert.match(sent[0] as string, /"ok":false/);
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

test('hanging up while arguments are still being written sends nothing', async () => {
  const { calls, sent } = setup();
  calls.handle(started('i', 'c', 'read_file'));
  calls.handle(args('i', '{"text":"half'));
  calls.cancelAll();
  calls.cancelAll();
  await tick();
  assert.deepEqual(sent, []);
});

test('an invalid final JSON after streamed arguments is answered failed and never run', async () => {
  let ran = 0;
  const { calls, sent } = setup(async () => { ran += 1; return { ok: true }; });
  calls.handle(started('i', 'c', 'read_file'));
  calls.handle(args('i', '{"text":'));
  calls.handle(done('i', 'c', 'read_file', '{"text":broken'));
  calls.handle(ended);
  await calls.whenIdle();
  assert.equal(ran, 0);
  assert.match(sent[0] as string, /not valid JSON/);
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


test('a final call whose identity differs from the one that started is answered failed and never run', async () => {
  let ran = 0;
  const { calls, sent } = setup(async () => { ran += 1; return { ok: true }; });
  calls.handle(started('i', 'original', 'read_file'));
  calls.handle(args('i', '{}'));
  calls.handle(done('i', 'replacement', 'read_file_other', '{}'));
  calls.handle(ended);
  await calls.whenIdle();
  assert.equal(ran, 0);
  assert.match(sent[0] as string, /"ok":false/);
});
