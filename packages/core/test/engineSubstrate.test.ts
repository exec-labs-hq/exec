/**
 * EngineSubstrate (feature 2026-07-27-realtime-voice-host, T8).
 *
 * Proves exec-audiod is a pure substrate behind the AudioSubstrate seam: mic frames
 * and speech-start events surface, downlink PCM opens one play segment fed by a
 * queue, and flush drops the device buffer AND closes the segment (barge-in).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EngineSubstrate, type EngineLike } from '../src/voice/realtime/engineSubstrate.js';

function fakeEngine() {
  const frameCallbacks = new Set<(pcm: Buffer) => void>();
  const eventCallbacks = new Set<(ev: { kind: 'speech_start' | 'speech_end' | 'turn_end' }) => void>();
  const plays: Array<{ id: number; format: string; chunks: Buffer[]; done: boolean }> = [];
  let flushes = 0;
  const engine: EngineLike = {
    onFrame: (cb) => {
      frameCallbacks.add(cb);
      return () => frameCallbacks.delete(cb);
    },
    onEvent: (cb) => {
      eventCallbacks.add(cb);
      return () => eventCallbacks.delete(cb);
    },
    async play(id, chunks, format) {
      const rec = { id, format, chunks: [] as Buffer[], done: false };
      plays.push(rec);
      for await (const c of chunks) rec.chunks.push(c);
      rec.done = true;
    },
    flush: () => { flushes += 1; },
  };
  return {
    engine, plays,
    get flushes() { return flushes; },
    mic: (b: Buffer) => frameCallbacks.forEach((callback) => callback(b)),
    speechStart: () => eventCallbacks.forEach((callback) => callback({ kind: 'speech_start' })),
  };
}

test('mic frames and speech-start cross the seam', () => {
  const f = fakeEngine();
  const sub = new EngineSubstrate(f.engine);
  const frames: Buffer[] = [];
  let started = 0;
  const stopFrames = sub.onFrame((p) => frames.push(p));
  const stopSpeech = sub.onSpeechStart(() => (started += 1));
  f.mic(Buffer.from([1]));
  f.speechStart();
  assert.deepEqual(frames, [Buffer.from([1])]);
  assert.equal(started, 1);

  stopFrames();
  stopSpeech();
  f.mic(Buffer.from([2]));
  f.speechStart();
  assert.deepEqual(frames, [Buffer.from([1])]);
  assert.equal(started, 1);
});

test('downlink audio opens one pcm24k segment fed by a queue', async () => {
  const f = fakeEngine();
  const sub = new EngineSubstrate(f.engine);
  sub.play(Buffer.from([1]));
  sub.play(Buffer.from([2]));
  assert.equal(f.plays.length, 1, 'a single segment, not one utterance per chunk');
  assert.equal(f.plays[0].format, 'pcm24k');
  sub.flush(); // close the segment so the play loop can drain
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(f.plays[0].chunks, [Buffer.from([1]), Buffer.from([2])]);
});

test('flush drops the device buffer and ends the segment (barge-in)', async () => {
  const f = fakeEngine();
  const sub = new EngineSubstrate(f.engine);
  sub.play(Buffer.from([1]));
  sub.flush();
  assert.equal(f.flushes, 1);
  await new Promise((r) => setImmediate(r));
  assert.equal(f.plays[0].done, true, 'segment ended');
  // A new segment opens lazily on the next audio.
  sub.play(Buffer.from([2]));
  assert.equal(f.plays.length, 2);
});

/** Engine whose play() settles only when the test says so, and drains its chunks. */
function controlledEngine() {
  const plays: Array<{
    id: number;
    chunks: Buffer[];
    resolve: () => void;
    reject: (e: Error) => void;
  }> = [];
  const engine: EngineLike = {
    onFrame: () => () => undefined,
    onEvent: () => () => undefined,
    play(id, chunks) {
      return new Promise<void>((resolve, reject) => {
        const rec = { id, chunks: [] as Buffer[], resolve, reject };
        plays.push(rec);
        void (async () => {
          for await (const c of chunks) rec.chunks.push(c);
        })();
      });
    },
    flush: () => undefined,
  };
  return { engine, plays };
}

const tick = () => new Promise((r) => setImmediate(r));
const liveQueue = (sub: EngineSubstrate) => (sub as unknown as { queue: unknown }).queue;

test('flushing during cold startup discards old PCM and only admits the replacement segment', async () => {
  const f = fakeEngine();
  let started!: (ready: boolean) => void;
  const startup = new Promise<boolean>((resolve) => { started = resolve; });
  const sub = new EngineSubstrate(f.engine, 'pcm24k', () => startup);
  sub.play(Buffer.from([1]));
  sub.flush();
  sub.play(Buffer.from([2]));
  sub.play(Buffer.from([3]));
  assert.equal(f.plays.length, 0, 'the engine is still starting');

  started(true);
  await tick();
  sub.flush();
  await tick();
  assert.equal(f.plays.length, 1);
  assert.deepEqual(f.plays[0].chunks, [Buffer.from([2]), Buffer.from([3])]);
  assert.equal(f.plays[0].done, true);
});

test('unexpected play rejection retires the segment; next audio opens a fresh one', async () => {
  const f = controlledEngine();
  const sub = new EngineSubstrate(f.engine);
  sub.play(Buffer.from([1]));
  f.plays[0].reject(new Error('engine stream failed'));
  await tick();
  assert.equal(liveQueue(sub), null, 'dead producer queue is not retained');
  sub.play(Buffer.from([2]));
  assert.equal(f.plays.length, 2);
  await tick();
  assert.deepEqual(f.plays[1].chunks, [Buffer.from([2])]);
  assert.deepEqual(f.plays[0].chunks, [Buffer.from([1])], 'old segment gets no new PCM');
});

test('unexpected play resolution retires the segment; next audio opens a fresh one', async () => {
  const f = controlledEngine();
  const sub = new EngineSubstrate(f.engine);
  sub.play(Buffer.from([1]));
  f.plays[0].resolve();
  await tick();
  assert.equal(liveQueue(sub), null);
  sub.play(Buffer.from([2]));
  assert.equal(f.plays.length, 2);
  await tick();
  assert.deepEqual(f.plays[1].chunks, [Buffer.from([2])]);
  assert.deepEqual(f.plays[0].chunks, [Buffer.from([1])]);
});

test('stale settlement after flush does not clear the replacement segment', async () => {
  const f = controlledEngine();
  const sub = new EngineSubstrate(f.engine);
  sub.play(Buffer.from([1]));
  sub.flush();
  sub.play(Buffer.from([2])); // replacement segment B
  assert.equal(f.plays.length, 2);
  const replacement = liveQueue(sub);
  f.plays[0].reject(new Error('flushed'));
  await tick();
  assert.equal(liveQueue(sub), replacement, 'replacement queue preserved');
  sub.play(Buffer.from([3]));
  assert.equal(f.plays.length, 2, 'still one live segment');
  await tick();
  assert.deepEqual(f.plays[1].chunks, [Buffer.from([2]), Buffer.from([3])]);
  assert.deepEqual(f.plays[0].chunks, [Buffer.from([1])], 'discarded PCM never replayed');
});
