/**
 * Regression suite for GPT-Live speech continuity, vendor-delegated turn detection, and vocal emotion.
 *
 * Covers the four failure modes reported in live usage:
 * 1. Holding the hotkey while talking/waiting dropped GPT-Live's early audio chunks (`floorTaken`),
 *    causing silence during the hold and speech starting from the middle on key release.
 * 2. Pressing and releasing PTT within 5s of an already-finished reply armed a 600ms `dropUntil`
 *    window (`RECENTLY_AUDIBLE_MS`), chopping off the beginning of fast (~350ms) replies.
 * 3. Custom client `TurnGate` RMS heuristics clipped quiet/short utterances and spliced pauses >200ms
 *    instead of streaming continuous audio to `gpt-live-1`'s native turn detection.
 * 4. `liveInstructions` lacked `gpt-live-1`'s native `<|SpawnThinking|>`, `Backchannel policy`,
 *    `Interruption policy`, `Delegation policy`, and natural emotional prosody guidance.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLiveBinding } from '../src/voice-input/liveBinding.js';
import { liveInstructions } from '../src/voice/live/instructions.js';
import { FLOOR_GRACE_MS } from '../src/voice/live/Playback.js';
import { audioFrames, FakeEngine, pcm, setup, tick } from './support/liveHarness.js';

const audioDelta = (marker: number) => ({
  type: 'session.output_audio.delta',
  delta: pcm(marker, 100).toString('base64'),
});

test('holding the hotkey stages GPT-Live replies without talking over the user and plays from chunk 1 on release or lock', async () => {
  const { input, engine, board } = setup({ playoutBufferMs: 0 });
  input.micOpened(true);
  await tick(30);
  const socket = board.sockets[0]!;

  engine.mic(pcm(4000, 100));
  // GPT-Live starts answering while the user still holds the hotkey:
  socket.emit(audioDelta(1100));
  socket.emit(audioDelta(1200));
  socket.emit(audioDelta(1300));
  assert.equal(engine.played.length, 0, 'never talks over the user while the PTT hotkey is still physically held');

  // Releasing the hotkey plays the staged opening words in order followed seamlessly by the rest:
  input.micClosed();
  socket.emit(audioDelta(1400));
  socket.emit(audioDelta(1500));
  assert.deepEqual(
    engine.played.map((chunk) => Math.abs(chunk.readInt16LE(0))),
    [1100, 1200, 1300, 1400, 1500],
    'releasing the hotkey must play from word 1 and never skip to the middle of the sentence',
  );
  await input.stop();
});

test('a follow-up PTT turn after a finished reply never drops the first 600ms of the new response', async () => {
  const { input, engine, board } = setup({ floorGraceMs: FLOOR_GRACE_MS, playoutBufferMs: 0 });
  input.micOpened(true);
  await tick(30);
  const socket = board.sockets[0]!;
  input.micClosed();

  // Turn 1 reply plays and finishes cleanly (no interruption):
  socket.emit(audioDelta(3000));
  assert.equal(engine.played.length, 1);
  await tick(650); // past SPEAKING_HOLD_MS (600ms), well inside old 5000ms RECENTLY_AUDIBLE_MS

  // Turn 2: user presses PTT, speaks briefly, and releases PTT:
  input.micOpened(true);
  engine.mic(pcm(4500, 100));
  input.micClosed();

  // GPT-Live responds 320ms later (inside 600ms FLOOR_GRACE_MS):
  await tick(320);
  socket.emit(audioDelta(4100));
  socket.emit(audioDelta(4200));
  assert.deepEqual(
    engine.played.slice(1).map((chunk) => Math.abs(chunk.readInt16LE(0))),
    [4100, 4200],
    'uninterrupted follow-up turns must never drop the opening words of the next reply',
  );
  await input.stop();
});

test('pressing PTT over an active reply flushes immediately, drops stale tail, and plays the new reply from word 1 on release', async () => {
  const { input, engine, board } = setup({ floorGraceMs: 40, playoutBufferMs: 0 });
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;
  socket.emit(audioDelta(5000));
  assert.equal(engine.played.length, 1);

  // User presses PTT to interrupt the active reply:
  input.micOpened(true);
  assert.equal(engine.flushes, 1, 'pressing PTT over an active reply flushes immediately');
  socket.emit(audioDelta(5001)); // stale tail right after barge-in
  assert.equal(engine.played.length, 1, 'stale tail inside floorGraceMs is dropped');

  await tick(55);
  // GPT-Live starts streaming the new reply just before the user releases PTT:
  socket.emit(audioDelta(6001));
  socket.emit(audioDelta(6002));
  input.micClosed();
  assert.deepEqual(
    engine.played.slice(1).map((chunk) => Math.abs(chunk.readInt16LE(0))),
    [6001, 6002],
    'fresh reply after grace plays cleanly from its opening chunk on release',
  );
  await input.stop();
});

test('production createLiveBinding delegates VAD to GPT-Live without dropping quiet words or mid-thought pauses', async () => {
  const engine = new FakeEngine();
  const board = setup().board;
  const live = createLiveBinding({
    conversationId: () => 'chat-1',
    voice: 'marin',
    substrate: engine,
    apiBaseUrl: 'http://127.0.0.1:8080',
    accessToken: async () => 'token',
    socketFactory: (url) => board.factory(url),
    send: () => undefined,
    newId: () => 'call-1',
    onSpeaking: () => undefined,
    onCall: () => undefined,
    onUnavailable: () => undefined,
  });
  live.start();
  try {
    live.micOpened(true);
    await tick(30);
    assert.equal(board.dials(), 1, 'dials immediately on mic open without waiting for 300ms local RMS');
    const socket = board.sockets[0]!;

    // Short quiet word (100ms @ RMS 320), 1200ms thinking pause, then continuation (100ms @ RMS 420):
    engine.mic(pcm(320, 100));
    for (let i = 0; i < 12; i += 1) engine.mic(pcm(0, 100));
    engine.mic(pcm(420, 100));

    const levels = audioFrames(socket).map((f) => Buffer.from(f.audio as string, 'base64').readInt16LE(0));
    assert.deepEqual(
      levels,
      [320, ...Array.from({ length: 12 }, () => 0), 420],
      'every captured frame reaches GPT-Live continuously with zero local clipping or pause deletion',
    );
  } finally {
    await live.stop();
  }
});

test('liveInstructions delegates through direct function calls and keeps expressive human vocal delivery', () => {
  const prompt = liveInstructions('Puck');
  assert.match(prompt, /Backchannel policy:/);
  assert.match(prompt, /Interruption policy:/);
  assert.match(prompt, /Delegation policy:/);
  assert.match(prompt, /Call the appropriate function directly/);
  assert.doesNotMatch(prompt, /SpawnThinking/);
  assert.match(prompt, /expressive|emotion|laugh|chuckle|warmth/i);
  assert.doesNotMatch(prompt, /stay completely silent: no "mm-hmm"/i);
});

test('long 7s PTT hold where delayed user transcript arrives after reply audio begins plays from word 1 on release without middle clipping', async () => {
  const { input, engine, board } = setup({ floorGraceMs: 600, playoutBufferMs: 0 });
  input.micOpened(true);
  await tick(30);
  const socket = board.sockets[0]!;

  // User speaks for ~6.2s while holding PTT (paced across real wall-clock ticks):
  engine.speechStart();
  for (let sec = 0; sec < 6; sec += 1) {
    for (let i = 0; i < 10; i += 1) engine.mic(pcm(2400, 100));
    await tick(800);
  }
  engine.mic(pcm(2400, 200));
  socket.emit({ type: 'session.input_transcript.delta', delta: 'Explain how the ', start_ms: 0, end_ms: 4500 });
  engine.speechEnd();

  // At ~6.5s (still holding PTT before 10s lock), GPT-Live begins streaming its answer (chunks 1..4):
  socket.emit(audioDelta(1001));
  socket.emit(audioDelta(1002));
  // Finger shift / breath triggers VAD start right before OpenAI's lagging ASR delivers the tail of the user's question:
  engine.speechStart();
  socket.emit({ type: 'session.input_transcript.delta', delta: 'auth token refreshes', start_ms: 4500, end_ms: 6200 });
  socket.emit(audioDelta(1003));
  socket.emit(audioDelta(1004));
  engine.speechEnd();

  // User unpresses hotkey at ~7.2s (before lock), and GPT-Live finishes the sentence (chunks 5..6):
  input.micClosed();
  socket.emit(audioDelta(1005));
  socket.emit(audioDelta(1006));
  await tick(30);

  const played = engine.played.map((chunk) => Math.abs(chunk.readInt16LE(0))).filter((v) => v > 0);
  assert.deepEqual(
    played,
    [1001, 1002, 1003, 1004, 1005, 1006],
    'every chunk from the very start of the reply must play in order without delayed-transcript self-interruption',
  );
  await input.stop();
});

test('long 7s PTT hold with a mid-thought pause suppresses premature reply over the user and plays the final reply from word 1 on release', async () => {
  const { input, engine, board } = setup({ floorGraceMs: 600, playoutBufferMs: 0 });
  input.micOpened(true);
  await tick(30);
  const socket = board.sockets[0]!;

  // Clause 1 (0..3.0s), then 800ms thinking pause while still holding PTT:
  for (let i = 0; i < 30; i += 1) engine.mic(pcm(2200, 100));
  await tick(1000);
  socket.emit({ type: 'session.input_transcript.delta', delta: 'Look at sidebar ', start_ms: 0, end_ms: 3000 });
  for (let i = 0; i < 8; i += 1) engine.mic(pcm(0, 100));
  await tick(800);

  // Premature mid-hold server reply arrives at 3.8s while user still holds PTT:
  socket.emit(audioDelta(9001));
  socket.emit(audioDelta(9002));
  assert.equal(engine.played.length, 0, 'must never talk over the user while the PTT hotkey is still held');

  // User continues Clause 2 (3.8..6.8s) while still holding PTT; server aborts premature reply and goes silent:
  for (let i = 0; i < 30; i += 1) engine.mic(pcm(2300, 100));
  await tick(2500);
  socket.emit({ type: 'session.input_transcript.delta', delta: 'lock state icon', start_ms: 3800, end_ms: 6800 });
  socket.emit(audioDelta(9003)); // stale tail of premature reply
  socket.emit(audioDelta(0));    // server back to carrier silence

  // User releases hotkey at ~7.0s (before lock); real reply arrives and plays from chunk 1:
  input.micClosed();
  socket.emit(audioDelta(2001));
  socket.emit(audioDelta(2002));
  socket.emit(audioDelta(2003));
  await tick(30);

  const played = engine.played.map((chunk) => Math.abs(chunk.readInt16LE(0))).filter((v) => v > 0);
  assert.deepEqual(
    played,
    [2001, 2002, 2003],
    'premature mid-hold reply is discarded and the final reply plays cleanly from its first word',
  );
  await input.stop();
});

test('hands-free delayed user transcript from before reply audio began never self-interrupts the reply', async () => {
  const { input, engine, board } = setup({ floorGraceMs: 600, playoutBufferMs: 0 });
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;

  // User speaks for 5s in hands-free mode; ASR has only reported up to 3.2s when GPT-Live starts answering:
  engine.speechStart();
  for (let i = 0; i < 50; i += 1) engine.mic(pcm(2400, 100));
  socket.emit({ type: 'session.input_transcript.delta', delta: 'Tell me about ', start_ms: 0, end_ms: 3200 });
  engine.speechEnd();

  // GPT-Live begins its reply:
  socket.emit(audioDelta(3001));
  socket.emit(audioDelta(3002));
  // Room noise / breath twitches VAD right as the delayed transcript for 3.2..5.0s arrives:
  engine.speechStart();
  socket.emit({ type: 'session.input_transcript.delta', delta: 'the release script', start_ms: 3200, end_ms: 5000 });
  socket.emit(audioDelta(3003));
  engine.speechEnd();

  assert.equal(engine.flushes, 0, 'delayed transcript of the prompt itself must never flush the reply');
  assert.deepEqual(
    engine.played.map((chunk) => Math.abs(chunk.readInt16LE(0))),
    [3001, 3002, 3003],
  );
  await input.stop();
});
