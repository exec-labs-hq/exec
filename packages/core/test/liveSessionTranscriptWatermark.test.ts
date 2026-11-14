/** The provider transcript watermark and confirmed interruption rule. No network or device. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LiveSession } from '../src/voice/live/LiveSession.js';
import { TranscriptInterruption } from '../src/voice/live/TranscriptInterruption.js';
import { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';

const tick = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));
const input = (delta: string, start: number, end: number) => ({ type: 'session.input_transcript.delta', delta, start_ms: start, end_ms: end });
const output = (delta: string, start: number, end: number) => ({ type: 'session.output_transcript.delta', delta, start_ms: start, end_ms: end });

async function live() {
  const socket = new FakeRealtimeSocket();
  const session = new LiveSession({ url: 'wss://voice.test/live', instructions: '', voice: 'marin', authorization: async () => 't', socketFactory: () => socket });
  const connecting = session.connect({});
  await tick();
  socket.open();
  await tick();
  socket.emit({ type: 'session.started', session: { id: 'live_1' } });
  await connecting;
  return { session, socket };
}

test('the watermark is null until a user transcript arrives, and never from output', async () => {
  const { session, socket } = await live();
  assert.equal(session.lastInputEndMs, null);
  socket.emit(output(' reply', 9000, 9200));
  assert.equal(session.lastInputEndMs, null, 'assistant transcripts do not advance it');
  socket.emit(input(' hello', 100, 400));
  assert.equal(session.lastInputEndMs, 400);
});

test('the watermark keeps the maximum user end, whatever order or size deltas arrive in', async () => {
  const { session, socket } = await live();
  socket.emit(input(' later', 3_000_000, 3_000_200));
  socket.emit(input(' earlier', 1_000, 1_200));
  assert.equal(session.lastInputEndMs, 3_000_200, 'an older range cannot move it back');
  socket.emit(input(' backwards', 3_100_000, 3_090_000));
  assert.equal(session.lastInputEndMs, 3_000_200, 'a range that ends before it starts is not trusted');
  socket.emit(output(' reply', 5_000_000, 5_000_200));
  assert.equal(session.lastInputEndMs, 3_000_200);
});

test('a new session starts with no watermark', async () => {
  const first = await live();
  first.socket.emit(input(' hello', 100, 400));
  const second = await live();
  assert.equal(second.session.lastInputEndMs, null);
  assert.equal(first.session.lastInputEndMs, 400);
});

function candidate() {
  let confirmed = 0;
  const gate = new TranscriptInterruption(() => { confirmed += 1; });
  return { gate, count: () => confirmed };
}

test('ranges the service had already reported are ignored; the first new range confirms once', () => {
  const { gate, count } = candidate();
  gate.begin(2000);
  gate.hear(' old', 1000, 1500); // before the watermark
  gate.hear(' duplicate', 1800, 2000); // ends at the watermark
  gate.hear(' overlap', 1900, 2300); // starts before it
  assert.equal(count(), 0);
  gate.hear(' stop', 2000, 2300); // starts at the watermark: a fresh continuation
  gate.hear(' talking', 2400, 2600);
  assert.equal(count(), 1, 'one callback per candidate');
  assert.equal(gate.end(), true);
});

test('a fast follow-up 200 ms after the last transcript confirms: no semantic gap threshold', () => {
  const { gate, count } = candidate();
  gate.begin(5000);
  gate.hear(' wait', 5200, 5500);
  assert.equal(count(), 1);
});

test('only the provider timeline matters: any offset, including millions of ms', () => {
  for (const base of [0, 90_000, 3_000_000, 3_600_000_000]) {
    const { gate, count } = candidate();
    gate.begin(base + 400);
    gate.hear(' old', base, base + 400);
    assert.equal(count(), 0, `old at ${base}`);
    gate.hear(' new', base + 600, base + 900);
    assert.equal(count(), 1, `new at ${base}`);
  }
});

test('no known transcript means any valid text confirms; invalid ranges never do', () => {
  const { gate, count } = candidate();
  gate.begin(null);
  gate.hear(' bad', 500, 400);
  gate.hear(' bad', Number.NaN, 400);
  gate.hear(' bad', 0, Number.POSITIVE_INFINITY);
  assert.equal(count(), 0);
  gate.hear(' hello', 0, 100);
  assert.equal(count(), 1);
  const nan = candidate();
  nan.gate.begin(Number.NaN);
  nan.gate.hear(' hello', 0, 100);
  assert.equal(nan.count(), 1, 'a non-finite watermark is treated as none');
});

test('sound annotations never confirm, including when split across deltas', () => {
  const { gate, count } = candidate();
  gate.begin(null);
  let at = 0;
  for (const text of ['', '  ', '...', ' [music', ' playing]', ' (applause)', '[clear', ' throat', ']', ' 😀']) gate.hear(text, at, at += 100);
  assert.equal(count(), 0);
  gate.hear(' Pineapple', at, at + 100);
  assert.equal(count(), 1);
});

test('letters and digits in any script confirm, and brackets close safely', () => {
  for (const text of ['Stop', 'ストップ', 'Стоп', '42', '] stop']) {
    const { gate, count } = candidate();
    gate.begin(null);
    gate.hear(text, 10, 20);
    assert.equal(count(), 1, text);
  }
});

test('end clears the candidate: unconfirmed ends false and late text cannot confirm', () => {
  const { gate, count } = candidate();
  gate.begin(1000);
  assert.equal(gate.end(), false);
  gate.hear(' late words', 9000, 9100);
  assert.equal(count(), 0);
  assert.equal(gate.end(), false);
});

test('begin resets annotation state; a confirmed candidate is kept until end; reset clears everything', () => {
  const { gate, count } = candidate();
  gate.begin(null);
  gate.hear(' [open', 10, 20);
  gate.begin(null);
  gate.hear(' hello', 30, 40);
  assert.equal(count(), 1, 'an unclosed annotation from the last candidate does not carry over');
  gate.begin(null);
  gate.hear(' same candidate', 50, 60);
  assert.equal(count(), 1, 'a begin inside a confirmed candidate keeps it and does not re-fire');
  gate.end();
  gate.begin(null);
  gate.hear(' again', 10, 20);
  assert.equal(count(), 2, 'each candidate may confirm once');
  gate.begin(null);
  gate.reset();
  gate.hear(' ignored', 10, 20);
  assert.equal(count(), 2);
});

test('hear without a candidate is harmless', () => {
  const { gate, count } = candidate();
  gate.hear(' hello', 10, 20);
  assert.equal(count(), 0);
});

test('force takes the floor once, survives a native begin, and end releases it', () => {
  const { gate, count } = candidate();
  gate.force();
  gate.force();
  assert.equal(count(), 1, 'one callback however often it is forced');
  gate.begin(5000);
  gate.hear(' words', 9000, 9100);
  assert.equal(count(), 1, 'the native start neither resets nor re-confirms it');
  assert.equal(gate.end(), true, 'speech end releases the explicit floor');
  assert.equal(gate.end(), false);
  gate.force();
  assert.equal(count(), 2, 'a later request is a new candidate');
});

test('force after an unconfirmed native begin confirms it; reset drops a forced floor', () => {
  const { gate, count } = candidate();
  gate.begin(1000);
  gate.hear(' [music]', 1500, 1600);
  gate.force();
  assert.equal(count(), 1);
  gate.reset();
  assert.equal(gate.end(), false, 'reset clears the forced floor');
  gate.begin(null);
  gate.hear(' hi', 5, 10);
  assert.equal(count(), 2, 'a fresh candidate works after reset');
});

test('requestNarration sends the verbatim request only while live', async () => {
  const idle = new LiveSession({ url: 'wss://voice.test/live', instructions: '', voice: 'marin', authorization: async () => 't' });
  assert.equal(idle.requestNarration('Hello'), false);
  const { session, socket } = await live();
  const before = socket.sent.length;
  assert.equal(session.requestNarration('Open the "File" menu'), true);
  assert.equal(socket.sent.length, before + 1);
  assert.equal(socket.sentFrames().at(-1)?.content, 'Open the "File" menu', 'the line itself, never an instruction the voice could read aloud');
  await session.close();
  assert.equal(session.requestNarration('Late'), false);
});
