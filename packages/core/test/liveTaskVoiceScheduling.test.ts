/** Worker results must wait through pauses in a reply and cannot compete for the next reply. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { LiveVoiceInput, type LiveVoiceInputDeps } from '../src/voice/live/LiveVoiceInput.js';
import { FLOOR_GRACE_MS, LINE_END_QUIET_MS } from '../src/voice/live/Playback.js';
import type { BackendTask } from '../src/voice/live/LiveCall.js';
import { controlFrames, FakeEngine, pcm, startTask, switchboard } from './support/liveHarness.js';

const settle = async (): Promise<void> => {
  // Tool output and backend generators cross several promise continuations.
  for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
};

async function clockedCall(t: TestContext, options: Partial<LiveVoiceInputDeps> = {}, finishDelegateReply = true) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const engine = new FakeEngine();
  const board = switchboard();
  const requests: BackendTask[] = [];
  const input = new LiveVoiceInput({
    substrate: engine,
    url: 'wss://api.example/v1/voice/live',
    authorization: async () => 'exec-test-token',
    voice: 'marin',
    socketFactory: (url) => board.factory(url),
    onSessionStarted: () => undefined,
    onSessionEnded: () => undefined,
    onRequest: (request) => requests.push(request),
    onSpeaking: () => undefined,
    onUnavailable: () => assert.fail('the fake call must connect'),
    newId: () => 'schedule-test',
    tailSilenceMs: 0,
    lineEndQuietMs: LINE_END_QUIET_MS,
    ...options,
  });
  input.start();
  t.after(async () => {
    const stopped = input.stop();
    t.mock.timers.tick(5);
    await stopped;
  });
  input.micOpened();
  await settle();
  t.mock.timers.tick(5);
  await settle();
  input.micClosed();
  const socket = board.sockets[0]!;
  startTask(socket, 'first', 'Read the first file.');
  startTask(socket, 'second', 'Read the second file.');
  await settle();
  assert.equal(requests.length, 2, 'both real production task paths were admitted');
  const advance = async (ms: number): Promise<void> => { t.mock.timers.tick(ms); await settle(); };
  const speak = (): void => socket.emit({ type: 'session.output_audio.delta', delta: pcm(9000).toString('base64') });
  const updates = (): string[] => controlFrames(socket)
    .filter((frame) => frame.type === 'session.commentary.append')
    .map((frame) => frame.content as string);
  if (finishDelegateReply) {
    // These cases concern later worker results: first finish the delegate's acknowledgement.
    speak();
    await advance(options.playoutBufferMs ?? 0);
    await advance(LINE_END_QUIET_MS + 1);
  }
  return { input, engine, socket, advance, speak, updates, playedBefore: engine.played.length };
}

test('a fast worker result waits for the delegated reply requested before any output audio arrives', async (t) => {
  const { input, socket, advance, speak, updates } = await clockedCall(t, {}, false);
  assert.equal(controlFrames(socket).filter((frame) => frame.type === 'response.create').length, 2,
    'both delegate continuations have actually been requested');
  socket.emit({ type: 'session.output_transcript.delta', delta: "I'll get started.", start_ms: 0, end_ms: 200 });
  input.update('first', 'done', 'The first file has twelve lines.');
  await settle();
  assert.deepEqual(updates(), [], 'transcript-first delegated speech owns the voice before its first audio packet');
  speak();
  await advance(LINE_END_QUIET_MS + 1);
  assert.deepEqual(updates(), ['Update on the work you started: The first file has twelve lines.']);
});

test('a held worker result stays held during an intra-reply pause longer than the speaking badge timeout', async (t) => {
  const { input, advance, speak, updates } = await clockedCall(t);
  speak();
  input.update('first', 'done', 'The first file has twelve lines.');
  await settle();
  await advance(1_100);
  assert.deepEqual(updates(), [], '600ms of quiet must not end a reply with a 1.1s pause');
  speak();
  await advance(LINE_END_QUIET_MS + 1);
  assert.deepEqual(updates(), ['Update on the work you started: The first file has twelve lines.']);
});

test('a worker result arriving inside an intra-reply pause waits for the resumed reply', async (t) => {
  const { input, advance, speak, updates } = await clockedCall(t);
  speak();
  await advance(800);
  input.update('first', 'done', 'The first file has twelve lines.');
  await settle();
  assert.deepEqual(updates(), [], 'a temporarily quiet speaking badge must not admit a competing reply');
  await advance(300);
  speak();
  await advance(LINE_END_QUIET_MS + 1);
  assert.deepEqual(updates(), ['Update on the work you started: The first file has twelve lines.']);
});

test('two fast worker completions cannot request two spoken replies before the first starts', async (t) => {
  const { input, advance, speak, updates } = await clockedCall(t);
  input.update('first', 'done', 'The first file has twelve lines.');
  input.update('second', 'done', 'The second file has ten lines.');
  await settle();
  assert.equal(updates().length, 1, 'only one reply may be requested before audio starts');
  speak();
  await advance(LINE_END_QUIET_MS + 1);
  assert.equal(updates().length, 2, 'the second result is delivered after the first reply finishes');
});

test('a reply that never starts cannot strand the next worker result forever', async (t) => {
  const { input, advance, updates } = await clockedCall(t);
  input.update('first', 'done', 'First.');
  input.update('second', 'done', 'Second.');
  await settle();
  await advance(7_999);
  assert.equal(updates().length, 1, 'the requested reply still has its bounded start window');
  await advance(1);
  assert.deepEqual(updates(), ['Update on the work you started: First.', 'Update on the work you started: Second.']);
});

test('a lesson cannot compete with a worker result whose audio has not arrived', async (t) => {
  const { input, advance, speak, updates } = await clockedCall(t);
  input.update('first', 'done', 'First.');
  await settle();
  input.narrate('lesson', 'This is the next lesson line.');
  assert.equal(updates().length, 1, 'the requested task reply owns the voice before its first packet');
  speak();
  await advance(LINE_END_QUIET_MS + 1);
  assert.equal(updates().length, 2, 'the lesson starts once the preceding reply finishes');
  assert.match(updates()[1]!, /This is the next lesson line/);
});

test('a worker result cannot compete with a lesson whose audio has not arrived', async (t) => {
  const { input, advance, speak, updates } = await clockedCall(t);
  input.narrate('lesson', 'This is the next lesson line.');
  input.update('first', 'done', 'First.');
  await settle();
  assert.equal(updates().length, 1, 'the requested lesson owns the voice before its first packet');
  speak();
  await advance(LINE_END_QUIET_MS + 1);
  assert.equal(updates()[1], 'Update on the work you started: First.');
});

test('queued audio keeps ownership through playback and reaches the engine byte for byte', async (t) => {
  const { input, engine, socket, advance, updates, playedBefore } = await clockedCall(t, { playoutBufferMs: 600 });
  const packets = Array.from({ length: 6 }, (_, index) => pcm(1_000 + index * 500));
  for (const packet of packets) socket.emit({ type: 'session.output_audio.delta', delta: packet.toString('base64') });
  input.update('first', 'done', 'First.');
  await settle();
  await advance(1_100);
  assert.deepEqual(updates(), [], 'queued speech and its final quiet period keep ownership');
  assert.deepEqual(engine.played.slice(playedBefore), packets, 'no samples are dropped, repeated, changed, or reordered');
  await advance(1_000);
  assert.deepEqual(updates(), ['Update on the work you started: First.']);
});

test('hanging up clears requested and held replies without output after the start deadline', async (t) => {
  const { input, advance, updates } = await clockedCall(t);
  input.update('first', 'done', 'First.');
  input.update('second', 'done', 'Second.');
  await settle();
  assert.equal(updates().length, 1);
  const stopped = input.stop();
  await advance(5);
  await stopped;
  await advance(10_000);
  assert.deepEqual(updates(), ['Update on the work you started: First.']);
});

test('taking the floor cancels the requested reply reservation before the person speaks again', async (t) => {
  const { input, advance, updates } = await clockedCall(t);
  input.update('first', 'done', 'First.');
  input.update('second', 'done', 'Second.');
  await settle();
  input.micOpened();
  await advance(1_000);
  assert.equal(updates().length, 1, 'nothing is spoken over the person');
  input.micClosed();
  await advance(FLOOR_GRACE_MS + 1);
  assert.deepEqual(updates(), ['Update on the work you started: First.', 'Update on the work you started: Second.'],
    'an interrupted request does not keep the next result waiting for its old deadline');
});
