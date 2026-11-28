/** REV-012: lazy dictation holds authorized audio in a bounded buffer and fails visibly. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  LazyDictationSession,
  MAX_BUFFERED_BYTES,
  PcmBuffer,
  type DialedDictation,
} from '../src/voice-input/lazyDictationBuffer.js';
import { createDictationSession } from '../src/voice-input/dictationSession.js';
import { dispatchVoiceCommand, type CommandPorts } from '../src/voice-input/hostCommands.js';
import type { Runtime, VoiceHostState } from '../src/voice-input/hostTypes.js';
import { VoiceInputSession } from '../src/voice-input/session.js';

class FakeSubstrate {
  listeners = new Set<(pcm: Buffer) => void>();
  onFrame(callback: (pcm: Buffer) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }
  emit(pcm: Buffer): void {
    for (const listener of [...this.listeners]) listener(pcm);
  }
}

class FakeDialed implements DialedDictation {
  sent: Buffer[] = [];
  stops = 0;
  ready!: () => void;
  fail!: (error: Error) => void;
  start = () => new Promise<void>((resolve, reject) => { this.ready = resolve; this.fail = reject; });
  stop = async () => { this.stops += 1; };
  bargeIn = () => undefined;
  discardPending = () => undefined;
  sendAudio = (pcm: Buffer) => { this.sent.push(Buffer.from(pcm)); };
}

function setup(options: { deadline?: number; buffer?: PcmBuffer } = {}) {
  const substrate = new FakeSubstrate();
  const dialed: FakeDialed[] = [];
  const unavailable: number[] = [];
  const lazy = new LazyDictationSession({
    substrate,
    makeSession: () => { const next = new FakeDialed(); dialed.push(next); return next; },
    onUnavailable: () => unavailable.push(1),
    readinessDeadlineMs: options.deadline ?? 5_000,
    ...(options.buffer ? { buffer: options.buffer } : {}),
  });
  return { substrate, dialed, unavailable, lazy };
}

const frame = (value: number, length = 4) => Buffer.alloc(length, value);
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test('binding a chat alone never dials or mints credentials', async () => {
  const { substrate, dialed, lazy } = setup();
  await lazy.start();
  await tick();
  assert.equal(dialed.length, 0);
  assert.equal(substrate.listeners.size, 1, 'it only listens for the first authorized frame');
});

test('the first frame dials once, buffered frames drain once in order, then live audio takes over', async () => {
  const { substrate, dialed, lazy, unavailable } = setup();
  await lazy.start();
  substrate.emit(frame(1));
  substrate.emit(frame(2));
  substrate.emit(frame(3));
  assert.equal(dialed.length, 1);
  assert.deepEqual(dialed[0]!.sent, [], 'nothing is sent before readiness');
  dialed[0]!.ready();
  await tick();
  assert.deepEqual(dialed[0]!.sent.map((pcm) => pcm[0]), [1, 2, 3]);
  assert.equal(substrate.listeners.size, 0, 'the real session now receives live frames itself');
  substrate.emit(frame(4));
  assert.equal(dialed[0]!.sent.length, 3, 'a live frame is not duplicated by the lazy owner');
  assert.equal(dialed.length, 1);
  assert.deepEqual(unavailable, []);
});

test('audio captured before an early release is still delivered on readiness', async () => {
  const { substrate, dialed, lazy } = setup();
  await lazy.start();
  substrate.emit(frame(7));
  // The key was released: no more frames arrive before the socket is ready.
  dialed[0]!.ready();
  await tick();
  assert.deepEqual(dialed[0]!.sent.map((pcm) => pcm[0]), [7]);
});

test('a socket that is not ready by the absolute deadline fails visibly and wipes the audio', async () => {
  const buffer = new PcmBuffer();
  const { substrate, dialed, lazy, unavailable } = setup({ deadline: 30, buffer });
  await lazy.start();
  substrate.emit(frame(9));
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(unavailable, [1]);
  assert.equal(buffer.size, 0);
  assert.equal(dialed[0]!.stops, 1);
  assert.equal(substrate.listeners.size, 0);
  dialed[0]!.ready();
  await tick();
  assert.deepEqual(dialed[0]!.sent, [], 'a late ready must not release wiped audio');
});

test('overflow fails visibly instead of dropping words or growing without bound', async () => {
  const { substrate, dialed, lazy, unavailable } = setup({ buffer: new PcmBuffer(8, 100) });
  await lazy.start();
  substrate.emit(frame(1));
  substrate.emit(frame(2));
  substrate.emit(frame(3));
  assert.deepEqual(unavailable, [1]);
  assert.equal(dialed[0]!.stops, 1);
  dialed[0]!.ready();
  await tick();
  assert.deepEqual(dialed[0]!.sent, []);
  assert.deepEqual(unavailable, [1], 'the failure is reported once');
});

test('a dial that errors fails visibly', async () => {
  const { substrate, dialed, lazy, unavailable } = setup();
  await lazy.start();
  substrate.emit(frame(1));
  dialed[0]!.fail(new Error('credentials unavailable'));
  await tick();
  assert.deepEqual(unavailable, [1]);
});

test('mute wipes held audio and it is never delivered', async () => {
  const { substrate, dialed, lazy } = setup();
  await lazy.start();
  const held = frame(5);
  substrate.emit(held);
  lazy.discardPending();
  dialed[0]!.ready();
  await tick();
  assert.deepEqual(dialed[0]!.sent, []);
});

test('a chat switch or sign-out while dialing stops the late session and delivers nothing', async () => {
  const { substrate, dialed, lazy, unavailable } = setup();
  await lazy.start();
  substrate.emit(frame(1));
  await lazy.stop();
  assert.equal(substrate.listeners.size, 0);
  dialed[0]!.ready();
  await tick();
  assert.deepEqual(dialed[0]!.sent, []);
  assert.equal(dialed[0]!.stops >= 1, true);
  assert.deepEqual(unavailable, []);
  substrate.emit(frame(2));
  assert.equal(dialed.length, 1, 'a stopped session never dials again');
});

test('the buffer copies frames, wipes what it releases and enforces both bounds', () => {
  const buffer = new PcmBuffer(8, 2);
  const source = frame(1);
  assert.equal(buffer.push(source), 'held');
  source.fill(9);
  const delivered: Buffer[] = [];
  const seen: number[] = [];
  buffer.drain((pcm) => { delivered.push(pcm); seen.push(pcm[0]!); });
  assert.deepEqual(seen, [1], 'the held frame is independent of the engine buffer');
  assert.ok(delivered[0]!.every((byte) => byte === 0), 'drained frames are wiped after delivery');
  assert.equal(buffer.push(frame(1, 5)), 'held');
  assert.equal(buffer.push(frame(1, 5)), 'overflow', 'byte bound');
  const small = new PcmBuffer(100, 1);
  assert.equal(small.push(frame(1)), 'held');
  assert.equal(small.push(frame(1)), 'overflow', 'frame bound');
  assert.equal(MAX_BUFFERED_BYTES, 24_000 * 2 * 8);
});

test('mode 0 keeps the eager session; mode 1 returns the lazy owner', () => {
  const args = {
    substrate: new FakeSubstrate(),
    voiceAdapter: {},
    cfg: { turnDetection: 'server_vad', realtimeVoice: 'Puck' },
    noiseReduction: 'near_field',
    model: 'gemini-3.8-live',
    target: 'chat',
    isTarget: () => true,
    send: () => undefined,
    publishUnavailable: () => undefined,
    newId: () => 'id',
  } as never as Parameters<typeof createDictationSession>[0];
  assert.ok(createDictationSession({ ...args, lazy: false }) instanceof VoiceInputSession);
  assert.ok(createDictationSession({ ...args, lazy: true }) instanceof LazyDictationSession);
});

test('muting while dialing drops trailing pipe frames, retires the dial, and dials cleanly once unmuted', async () => {
  const { substrate, dialed, lazy, unavailable } = setup();
  await lazy.start();
  const state: VoiceHostState = {
    voiceSession: lazy, liveInput: null, liveSpeaking: false, liveThinking: false, liveCallUp: false,
    captureWasOpen: true, voiceBinding: { conversationId: 'c1', model: 'm', voice: '', spokenReplies: false },
    voiceSessionGeneration: 1, pttHeld: true, handsfreeLocked: false, voiceMuted: false, shuttingDown: false,
  };
  const ops: CommandPorts = {
    bindConversation: async () => undefined, clearBinding: async () => undefined,
    applyCaptureGate: () => undefined, shutdown: async () => undefined,
    send: () => undefined, diag: () => undefined,
    talkKeys: { pressed: () => undefined, released: () => undefined, reset: () => undefined },
    wake: { setEnabled: () => undefined },
    dictation: { start: () => undefined, stop: () => undefined, cancel: () => undefined, retry: () => undefined },
  };
  const run = (msg: Parameters<typeof dispatchVoiceCommand>[2]) =>
    dispatchVoiceCommand(state, {} as Runtime, msg, ops);

  // First spoken frame starts dialing.
  substrate.emit(frame(1));
  assert.equal(dialed.length, 1);

  // Mute arrives while dial() is still in flight, followed by trailing pipe frames from exec-audiod.
  run({ t: 'set_voice_muted', muted: true });
  substrate.emit(frame(2));
  substrate.emit(frame(3));

  // The aborted dial finishes connecting: zero frames may be uploaded and it must be stopped.
  dialed[0]!.ready();
  await tick();
  assert.deepEqual(dialed[0]!.sent, [], 'trailing pipe frames after mute must never be uploaded');
  assert.equal(dialed[0]!.stops >= 1, true, 'the muted in-flight dial is retired');
  assert.equal(dialed.length, 1, 'frames while muted do not start another dial');
  assert.deepEqual(unavailable, []);

  // Unmuting leaves the lazy session ready to dial fresh on the next spoken frame.
  run({ t: 'set_voice_muted', muted: false });
  substrate.emit(frame(9));
  assert.equal(dialed.length, 2, 'fresh speech after unmute dials a new session');
  dialed[1]!.ready();
  await tick();
  assert.deepEqual(dialed[1]!.sent.map((pcm) => pcm[0]), [9]);

  // Also check idle start auto-unmute path when a new gesture starts after a muted release.
  const second = setup();
  await second.lazy.start();
  state.voiceSession = second.lazy;
  substrate.listeners.clear();
  second.substrate.emit(frame(4));
  run({ t: 'set_voice_muted', muted: true });
  run({ t: 'ptt_stop' });
  second.substrate.emit(frame(5));
  run({ t: 'ptt_start' });
  second.substrate.emit(frame(6));
  // First aborted dial settles AFTER the post-unmute dial has already started.
  second.dialed[0]!.ready();
  await tick();
  assert.deepEqual(second.dialed[0]!.sent, []);
  assert.equal(second.dialed.length, 2);
  second.dialed[1]!.ready();
  await tick();
  assert.deepEqual(second.dialed[1]!.sent.map((pcm) => pcm[0]), [6]);
});
