/**
 * Voice playout prebuffer: the real `Playback` against a deterministic fake 24 kHz device on a virtual
 * clock. Reproduces the measured arrival pattern (100 ms packets, one 517 ms gap) that left ~400 ms of
 * silence inside a phrase, and the rules that keep buffering from touching interruptions.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Playback, type PlaybackDeps } from '../src/voice/live/Playback.js';

const SAMPLES_PER_MS = 24;
const CHUNK_MS = 100;

function chunk(index: number, ms = CHUNK_MS): Buffer {
  const out = Buffer.alloc(ms * SAMPLES_PER_MS * 2);
  for (let i = 0; i < out.length / 2; i += 1) out.writeInt16LE(1_000 + ((i * 7 + index * 131) % 5_000), i * 2);
  return out;
}

/** Plays 1 ms (24 samples) per virtual millisecond; silence once its queue runs dry after first play. */
class FakeDevice {
  queue: number[] = [];
  rendered: number[] = [];
  plays: Buffer[] = [];
  flushes = 0;
  firstPlayAt: number | null = null;
  constructor(private readonly clock: { now: number }) {}
  play = (pcm: Buffer): void => {
    this.firstPlayAt ??= this.clock.now;
    this.plays.push(pcm);
    for (let i = 0; i < pcm.length; i += 2) this.queue.push(pcm.readInt16LE(i));
  };
  flush = (): void => { this.flushes += 1; this.queue = []; };
  renderMs(): void {
    if (this.firstPlayAt === null) return;
    for (let i = 0; i < SAMPLES_PER_MS; i += 1) this.rendered.push(this.queue.shift() ?? 0);
  }
}

function rig(playoutBufferMs?: number) {
  const clock = { now: 0 };
  const device = new FakeDevice(clock);
  const speaking: boolean[] = [];
  const deps: PlaybackDeps = {
    substrate: device,
    onSpeaking: (s) => speaking.push(s),
    lines: { voiceStarted: () => undefined, voiceStopped: () => undefined, interrupted: () => undefined },
    touch: () => undefined,
    onOpen: () => undefined,
    ...(playoutBufferMs === undefined ? {} : { playoutBufferMs }),
    playoutNow: () => clock.now,
  };
  const playback = new Playback(deps);
  const advance = (ms: number): void => { for (let i = 0; i < ms; i += 1) { clock.now += 1; device.renderMs(); } };
  return { clock, device, playback, advance, speaking };
}

/** Arrival times of the measured reply: six 100 ms packets, one 517 ms gap, then 100 ms again. */
function arrivals(count: number): number[] {
  const times: number[] = [];
  let t = 0;
  for (let i = 0; i < count; i += 1) {
    times.push(t);
    t += i === 5 ? 517 : CHUNK_MS;
  }
  return times;
}

function runReply(buffer: number | undefined, count = 12) {
  const r = rig(buffer);
  const chunks = Array.from({ length: count }, (_, i) => chunk(i));
  const times = arrivals(count);
  const end = times[count - 1]! + 1_000;
  let next = 0;
  while (r.clock.now < end) {
    while (next < count && times[next] === r.clock.now) r.playback.voice(chunks[next++]!);
    r.advance(1);
  }
  const reference = Buffer.concat(chunks);
  const samples = Array.from({ length: reference.length / 2 }, (_, i) => reference.readInt16LE(i * 2));
  return { ...r, samples };
}

test('the measured 517 ms packet gap is rendered gaplessly: once, in order, no interior silence', () => {
  const r = runReply(600);
  assert.ok(r.device.firstPlayAt !== null && r.device.firstPlayAt <= 600, `first play at ${r.device.firstPlayAt}`);
  const body = r.device.rendered.slice(0, r.samples.length);
  assert.deepEqual(body, r.samples, 'rendered PCM equals the uninterrupted reference exactly');
  assert.ok(r.device.rendered.slice(r.samples.length).every((s) => s === 0), 'nothing but silence after the reply');
  assert.equal(r.device.plays.length, 12, 'every chunk reached the device once');
  r.playback.silence();
});

test('without buffering the same arrivals render ~417 ms of zeros inside the phrase', () => {
  const r = runReply(undefined);
  const interiorZeros = r.device.rendered.slice(0, r.samples.length).filter((s) => s === 0).length;
  assert.ok(interiorZeros >= 400 * SAMPLES_PER_MS, `zeros: ${interiorZeros}`);
  r.playback.silence();
});

test('buffer 0 forwards every chunk immediately', () => {
  const r = rig(0);
  r.playback.voice(chunk(0));
  assert.equal(r.device.plays.length, 1);
  r.playback.silence();
});

test('the person taking the floor flushes at once and drops pending audio for good', () => {
  const r = rig(600);
  r.playback.voice(chunk(0));
  r.advance(100);
  r.playback.voice(chunk(1));
  r.playback.takeFloor();
  r.playback.releaseFloor();
  r.advance(1_000);
  assert.equal(r.device.plays.length, 0, 'buffered audio never leaked out');
  assert.deepEqual(r.speaking, [], 'never reported speaking');
  // Stale pending state must not combine with new audio after an interruption.
  r.playback.voice(chunk(2));
  r.advance(300);
  assert.equal(r.device.plays.length, 0, 'a fresh prime starts from zero, not from stale chunks');
  r.playback.silence();
});

test('a genuine interruption of audible, released speech still flushes immediately', () => {
  const r = rig(600);
  for (let i = 0; i < 6; i += 1) { r.playback.voice(chunk(i)); r.advance(100); }
  assert.equal(r.device.plays.length, 6);
  r.playback.takeFloor();
  assert.equal(r.device.flushes, 1);
  assert.deepEqual(r.speaking, [true, false]);
  r.playback.silence();
});

test('speaking follows the release to the device, not the first arrival', () => {
  const r = rig(600);
  r.playback.voice(chunk(0));
  assert.deepEqual(r.speaking, []);
  for (let i = 1; i < 6; i += 1) { r.advance(100); r.playback.voice(chunk(i)); }
  assert.deepEqual(r.speaking, [true]);
  r.playback.silence();
});

test('after an underflow available chunks resume immediately without another startup delay', () => {
  const r = rig(600);
  for (let i = 0; i < 6; i += 1) { r.playback.voice(chunk(i)); r.advance(100); }
  r.advance(2_000); // far longer than the reserve
  r.playback.voice(chunk(6));
  assert.equal(r.device.plays.length, 7, 'available audio must resume immediately after starvation');
  for (let i = 7; i < 12; i += 1) { r.advance(100); r.playback.voice(chunk(i)); }
  assert.equal(r.device.plays.length, 12, 'every later packet is forwarded as it arrives');
  r.playback.silence();
});

test('empty frames are skipped and never fill or release the buffer', () => {
  const r = rig(600);
  for (let i = 0; i < 300; i += 1) r.playback.voice(Buffer.alloc(0));
  r.playback.voice(chunk(0));
  assert.equal(r.device.plays.length, 0);
  r.playback.silence();
});

test('pending chunks are bounded and released unchanged, and the setting is capped at 1000 ms', () => {
  const r = rig(5_000);
  const tiny = Buffer.alloc(2, 1);
  tiny.writeInt16LE(2_000, 0);
  for (let i = 0; i < 256; i += 1) r.playback.voice(tiny);
  assert.equal(r.device.plays.length, 256, 'the 256-chunk bound releases all, dropping nothing');
  const s = rig(5_000);
  for (let i = 0; i < 9; i += 1) s.playback.voice(chunk(i));
  assert.equal(s.device.plays.length, 0, '900 ms is below the 1000 ms cap');
  s.playback.voice(chunk(9));
  assert.equal(s.device.plays.length, 10, '1000 ms reached the cap');
  r.playback.silence();
  s.playback.silence();
});

test('a short reply that never fills the buffer is still played after the wait, by timer', async () => {
  const r = rig(40);
  r.playback.voice(chunk(0, 10));
  assert.equal(r.device.plays.length, 0);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(r.device.plays.length, 1);
  r.playback.silence();
});

test('ending a call cancels a real pending timer without leaking speech later', async () => {
  const r = rig(40);
  r.playback.voice(chunk(0, 10));
  r.playback.silence();
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(r.device.plays.length, 0);
  assert.deepEqual(r.speaking, []);
});

test('queued silence does not let Speaking or lesson cues run ahead of audible speech', async () => {
  const speaking: boolean[] = [];
  const cues: string[] = [];
  const playback = new Playback({
    substrate: { play: () => undefined, flush: () => undefined },
    playoutBufferMs: 40,
    onSpeaking: (value) => speaking.push(value),
    lines: { voiceStarted: () => cues.push('started'), voiceStopped: () => undefined, interrupted: () => undefined },
    touch: () => undefined,
    onOpen: () => undefined,
  });
  try {
    for (let i = 0; i < 4; i += 1) playback.voice(Buffer.alloc(480)); // 40 ms silence is queued.
    playback.voice(chunk(0, 10));
    assert.deepEqual(speaking, [], 'the loud packet is behind queued silence');
    assert.deepEqual(cues, [], 'the drawing must wait for that packet to reach the speakers');
    assert.equal(playback.pending, true, 'a queued reply still owns the voice');
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.deepEqual(speaking, [true]);
    assert.deepEqual(cues, ['started']);
  } finally {
    playback.silence();
  }
});

test('past audible markers are retired while the floor is closed', async () => {
  const playback = new Playback({
    substrate: { play: () => undefined, flush: () => undefined },
    playoutBufferMs: 40, floorGraceMs: 200,
    onSpeaking: () => undefined,
    lines: { voiceStarted: () => undefined, voiceStopped: () => undefined, interrupted: () => undefined },
    touch: () => undefined, onOpen: () => undefined,
  });
  try {
    for (let i = 0; i < 4; i += 1) playback.voice(chunk(i, 10));
    playback.releaseFloor();
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(playback.pending, false, 'a blocked cue must not keep rescheduling in the past');
  } finally {
    playback.silence();
  }
});

test('hang-up cancels queued audible cues after PCM was handed to the device', async () => {
  const cues: boolean[] = [];
  let flushes = 0;
  const playback = new Playback({
    substrate: { play: () => undefined, flush: () => { flushes += 1; } }, playoutBufferMs: 40,
    onSpeaking: (value) => cues.push(value),
    lines: { voiceStarted: () => undefined, voiceStopped: () => undefined, interrupted: () => undefined },
    touch: () => undefined, onOpen: () => undefined,
  });
  for (let i = 0; i < 4; i += 1) playback.voice(Buffer.alloc(480));
  playback.voice(chunk(0, 10));
  playback.silence();
  assert.equal(flushes, 1, 'the queued voice must leave the native device before becoming audible');
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(cues, []);
});

test('taking the floor flushes native speech queued behind silence before Speaking begins', () => {
  const r = rig(40);
  for (let i = 0; i < 4; i += 1) r.playback.voice(Buffer.alloc(480));
  r.playback.voice(chunk(0, 10));
  assert.deepEqual(r.speaking, []);
  r.playback.takeFloor();
  assert.equal(r.device.flushes, 1);
  assert.equal(r.device.queue.length, 0);
  r.playback.silence();
});
