/** Playback owns its native output segment even when every queued sample is silent. */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { pcmPlaybackChunks } from '../src/audio/pcmPlaybackChunks.js';
import { Playback, type PlaybackDeps } from '../src/voice/live/Playback.js';
import { EngineSubstrate, type EngineLike } from '../src/voice/realtime/engineSubstrate.js';

interface Segment {
  id: number;
  stream: AsyncGenerator<Buffer>;
  cancel(): void;
}

interface CallOptions {
  playoutBufferMs?: number;
  lines?: Partial<PlaybackDeps['lines']>;
}

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 16; turn += 1) await Promise.resolve();
};
const silence = (): Buffer => Buffer.alloc(4_800); // 100ms of 24kHz PCM16.
function speech(): Buffer {
  const pcm = silence();
  for (let offset = 0; offset < pcm.length; offset += 2) pcm.writeInt16LE(2_000, offset);
  return pcm;
}

/** Native terminal settlement cancels the real paced iterator, as EngineClient.play does. */
function rig(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  t.mock.method(performance, 'now', () => 0);
  const segments: Segment[] = [];
  let flushes = 0;
  const engine: EngineLike = {
    onFrame: () => () => undefined,
    onEvent: () => () => undefined,
    play(id, chunks, format) {
      let finish!: () => void;
      const terminal = new Promise<void>(resolve => { finish = resolve; });
      segments.push({ id, stream: pcmPlaybackChunks(chunks, format, terminal), cancel: finish });
      return terminal;
    },
    flush() {
      flushes += 1;
      for (const segment of segments) segment.cancel();
    },
  };
  const substrate = new EngineSubstrate(engine);
  const plays: Buffer[] = [];
  const calls: Playback[] = [];
  const call = ({ playoutBufferMs = 0, lines = {} }: CallOptions = {}): Playback => {
    const playback = new Playback({
      substrate: {
        play: pcm => { plays.push(pcm); substrate.play(pcm); },
        flush: () => substrate.flush(),
      },
      playoutBufferMs,
      onSpeaking: () => undefined,
      lines: { voiceStarted: () => undefined, voiceStopped: () => undefined, interrupted: () => undefined, ...lines },
      touch: () => undefined, onOpen: () => undefined,
    });
    calls.push(playback);
    return playback;
  };
  t.after(async () => {
    for (const playback of calls) playback.silence();
    substrate.flush();
    await settle();
    for (const segment of segments) await segment.stream.return(undefined);
  });
  return { call, plays, segments, get flushes() { return flushes; } };
}

test('hangup cancels silent PCM already handed to the native output segment', async t => {
  const r = rig(t);
  const call = r.call();
  // Accepted PCM is queued at the substrate; the native writer has not pulled it yet.
  for (let packet = 0; packet < 173; packet += 1) call.voice(silence());
  assert.equal(r.segments.length, 1);
  assert.equal(call.speaking, false);
  assert.equal(call.pending, false, 'silent output does not reserve an audible reply');
  call.silence();
  assert.equal((await r.segments[0]!.stream.next()).done, true, 'hangup must cancel the old stream, not write its queued silence');
  assert.equal(r.flushes, 1);
});

test('the next call starts a fresh segment whose first native write is its own speech', async t => {
  const r = rig(t);
  const old = r.call();
  for (let packet = 0; packet < 173; packet += 1) old.voice(silence());
  old.silence();
  const next = r.call();
  const expected = speech();
  next.voice(expected);
  assert.equal(r.segments.length, 2, 'new speech must not queue behind 17.3 seconds from the old call');
  assert.notEqual(r.segments[0]!.id, r.segments[1]!.id);
  assert.equal((await r.segments[0]!.stream.next()).done, true);
  const first = await r.segments[1]!.stream.next();
  assert.equal(first.done, false);
  assert.deepEqual(first.value, expected, 'no old silent prefix reaches the replacement segment');
});

test('barge-in also retires an entirely silent active output segment', async t => {
  const r = rig(t);
  const call = r.call();
  call.voice(silence());
  call.takeFloor();
  assert.equal((await r.segments[0]!.stream.next()).done, true, 'taking the floor cancels silent output too');
  assert.equal(r.flushes, 1);
  call.releaseFloor();
  call.voice(speech());
  assert.equal(r.segments.length, 2);
});

test('repeated cancellation by an old call cannot flush its replacement output', async t => {
  const r = rig(t);
  const old = r.call();
  old.voice(speech());
  old.silence();
  assert.equal(r.flushes, 1);
  const next = r.call();
  const expected = speech();
  next.voice(expected);
  old.silence();
  old.takeFloor();
  old.silence();
  assert.equal(r.flushes, 1, 'ownership is retired once, even while old speech counts as recently audible');
  assert.deepEqual((await r.segments[1]!.stream.next()).value, expected);
});

test('unused playback does not flush another call output', async t => {
  const r = rig(t);
  const unused = r.call();
  const owner = r.call();
  const expected = speech();
  owner.voice(expected);
  unused.silence();
  unused.takeFloor();
  assert.equal(r.flushes, 0);
  assert.deepEqual((await r.segments[0]!.stream.next()).value, expected);
});

test('PCM held only in a call prebuffer does not claim the shared native output', async t => {
  const r = rig(t);
  const buffered = r.call({ playoutBufferMs: 600 });
  buffered.voice(speech());
  assert.equal(r.segments.length, 0, 'nothing has reached substrate.play');
  const owner = r.call();
  const expected = speech();
  owner.voice(expected);
  buffered.silence();
  assert.equal(r.flushes, 0);
  assert.deepEqual((await r.segments[0]!.stream.next()).value, expected);
});

test('voiceStarted taking the floor stops a released batch after its first native write', async t => {
  const r = rig(t);
  let started = 0;
  const call: Playback = r.call({ playoutBufferMs: 600, lines: { voiceStarted: () => { started += 1; call.takeFloor(); } } });
  for (let packet = 0; packet < 6; packet += 1) call.voice(speech());
  assert.equal(started, 1);
  assert.equal(r.plays.length, 1, 'the remaining five released packets cannot reach substrate.play');
  assert.equal(r.segments.length, 1, 'reentrant interruption cannot reopen the retired segment');
  assert.equal(r.flushes, 1);
  assert.equal(call.speaking, false);
  assert.equal((await r.segments[0]!.stream.next()).done, true);
  call.silence();
  assert.equal(r.flushes, 1);
});

test('interrupted reentering silence retires output once and later cleanup preserves the next call', async t => {
  const r = rig(t);
  let interrupted = 0;
  const old: Playback = r.call({ lines: { interrupted: () => { interrupted += 1; old.silence(); } } });
  old.voice(silence());
  old.takeFloor();
  assert.equal(interrupted, 1);
  assert.equal(r.flushes, 1);
  assert.equal((await r.segments[0]!.stream.next()).done, true);
  const next = r.call();
  const expected = speech();
  next.voice(expected);
  old.silence();
  old.takeFloor();
  assert.equal(r.flushes, 1, 'old cleanup has no output ownership left to cancel');
  assert.equal(r.segments.length, 2);
  assert.deepEqual((await r.segments[1]!.stream.next()).value, expected);
});
