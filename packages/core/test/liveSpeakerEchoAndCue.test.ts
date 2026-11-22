/**
 * Regression tests for hands-free speaker self-echo shielding, awaiting-cue suppression while
 * playout buffers incoming reply audio, EngineSubstrate echo-leakage VAD filtering, and language
 * + post-delegation wait policy.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EngineSubstrate, type EngineLike } from '../src/voice/realtime/engineSubstrate.js';
import { liveInstructions } from '../src/voice/live/instructions.js';
import type { FakeRealtimeSocket } from '../src/voice/realtime/socket.js';
import { rms } from '../src/voice/live/level.js';
import { audioFrames, pcm, setup, tick } from './support/liveHarness.js';

function sentMicLevels(socket: FakeRealtimeSocket): number[] {
  return audioFrames(socket).map((frame: unknown) => {
    const audio = frame && typeof frame === 'object' && 'audio' in frame && typeof frame.audio === 'string' ? frame.audio : '';
    return Math.round(rms(Buffer.from(audio, 'base64')));
  });
}

test('hands-free speaker playback shields unvoiced echo from uplink and flushes pre-roll on human barge-in', async () => {
  const { input, engine, board } = setup({ playoutBufferMs: 1_000, floorGraceMs: 40 });
  input.micOpened(false);
  await tick(30);
  const socket = board.sockets[0]!;

  // Model begins streaming reply audio (held in 1s playout buffer, then playing through speakers):
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(6_000, 400).toString('base64') });
  const beforeEcho = socket.sent.length;

  // Residual speaker echo hits the open hands-free mic while local VAD sees no human speech:
  engine.mic(pcm(1_400, 40));
  engine.mic(pcm(1_500, 40));

  const echoFrames = socket.sentFrames().slice(beforeEcho).filter((f) => f.type === 'session.input_audio.append');
  assert.equal(echoFrames.length, 2, 'uplink pacing continues with comfort silence frames');
  for (const frame of echoFrames) {
    const buf = Buffer.from(String(frame.audio), 'base64');
    assert.equal(rms(buf), 0, 'unvoiced speaker bleed must be zeroed so Gemini cannot self-interrupt or echo-loop');
  }

  // Now the human genuinely barges in: soft lead-in consonant right before speechStart + live voice reach upstream:
  const beforeBarge = socket.sent.length;
  engine.mic(pcm(2_200, 40)); // soft lead-in consonant 40ms before Silero confirms speech_start
  engine.speechStart();
  engine.mic(pcm(7_000, 40));

  const bargeLevels = socket.sentFrames().slice(beforeBarge)
    .filter((f) => f.type === 'session.input_audio.append')
    .map((f) => Math.round(rms(Buffer.from(String(f.audio), 'base64'))));
  assert.equal(bargeLevels[0], 0);
  assert.ok(bargeLevels.includes(2_200), `barge-in pre-roll must preserve lead-in consonant, got ${JSON.stringify(bargeLevels)}`);
  assert.equal(bargeLevels.at(-1), 7_000);

  // Degraded no-VAD / reopened turn with direct human voice (>= 3000 RMS) passes straight through:
  engine.speechEnd();
  socket.emit({ type: 'session.output_audio.delta', delta: pcm(6_000, 200).toString('base64') });
  const beforeDirect = socket.sent.length;
  engine.mic(pcm(6_000, 40));
  const directLevels = socket.sentFrames().slice(beforeDirect)
    .filter((f) => f.type === 'session.input_audio.append')
    .map((f) => Math.round(rms(Buffer.from(String(f.audio), 'base64'))));
  assert.deepEqual(directLevels, [6_000]);
  assert.ok(sentMicLevels(socket).length >= 6);
  await input.stop();
});

test('awaiting-reply cue does not chime once reply audio is arriving inside the 1s playout buffer', async () => {
  let cues = 0;
  const { input, engine, board } = setup({
    playoutBufferMs: 1_000,
    awaitingCueMs: 80,
    onAwaitingReply: () => { cues += 1; },
  });
  input.micOpened(true);
  await tick(30);
  engine.mic(pcm(8_000, 60));
  input.micClosed();

  // Reply audio arrives at 20ms, well before awaitingCueMs (80ms), though playoutBufferMs holds it for 1000ms:
  await tick(20);
  board.sockets[0]!.emit({ type: 'session.output_audio.delta', delta: pcm(9_000, 100).toString('base64') });

  await tick(120);
  assert.equal(cues, 0, 'VoiceCue::Thinking must not fire over buffered reply audio');
  await input.stop();
});

test('EngineSubstrate suppresses speaker-correlated echo VAD twitches across multiple subscribers while preserving real speech and detaching cleanly', () => {
  const listeners: Array<(ev: { kind: 'speech_start' | 'speech_end' | 'turn_end'; echo?: { mic_rms?: number; far_rms?: number; aec_rms?: number; echo_correlation?: number } }) => void> = [];
  const fakeEngine: EngineLike = {
    onFrame: () => () => undefined,
    onEvent: (cb) => {
      const fn = cb as (typeof listeners)[number];
      listeners.push(fn);
      return () => {
        const idx = listeners.indexOf(fn);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    },
    play: async () => undefined,
    flush: () => undefined,
  };
  const substrate = new EngineSubstrate(fakeEngine);
  const seenA: string[] = [];
  const seenB: string[] = [];
  const unsubStartA = substrate.onSpeechStart(() => seenA.push('start'));
  const unsubEndA = substrate.onSpeechEnd(() => seenA.push('end'));
  const unsubStartB = substrate.onSpeechStart(() => seenB.push('start'));
  const unsubEndB = substrate.onSpeechEnd(() => seenB.push('end'));

  assert.equal(listeners.length, 1, 'EngineSubstrate must share a single underlying engine.onEvent listener');

  const emit = (ev: Parameters<(typeof listeners)[number]>[0]) => { for (const fn of [...listeners]) fn(ev); };

  // 1. Pure speaker leakage (high far_rms, high correlation, residual weaker than far-end): suppressed for all subscribers!
  emit({ kind: 'speech_start', echo: { mic_rms: 0.06, far_rms: 0.09, aec_rms: 0.03, echo_correlation: 0.82 } });
  emit({ kind: 'speech_end', echo: { mic_rms: 0.02, far_rms: 0.08, aec_rms: 0.01, echo_correlation: 0.75 } });
  assert.deepEqual(seenA, [], 'first subscriber must not see correlated speaker echo');
  assert.deepEqual(seenB, [], 'second subscriber must not see unmatched speech_end after first suppressed it');

  // 2. Human double-talk over speaker (aec_rms >= far_rms): preserved for all subscribers!
  emit({ kind: 'speech_start', echo: { mic_rms: 0.18, far_rms: 0.08, aec_rms: 0.12, echo_correlation: 0.72 } });
  emit({ kind: 'speech_end', echo: { mic_rms: 0.02, far_rms: 0.05, aec_rms: 0.01, echo_correlation: 0.2 } });
  assert.deepEqual(seenA, ['start', 'end']);
  assert.deepEqual(seenB, ['start', 'end']);

  // 3. Unsubscribing all listeners detaches engine.onEvent and resets suppression state cleanly:
  emit({ kind: 'speech_start', echo: { mic_rms: 0.06, far_rms: 0.09, aec_rms: 0.03, echo_correlation: 0.82 } });
  unsubStartA();
  unsubEndA();
  unsubStartB();
  assert.equal(listeners.length, 1, 'engine.onEvent remains attached while one listener is active');
  unsubEndB();
  assert.equal(listeners.length, 0, 'engine.onEvent must detach once all speech listeners unsubscribe');

  const seenAfterReattach: string[] = [];
  const unsubEndReattached = substrate.onSpeechEnd(() => seenAfterReattach.push('end'));
  assert.equal(listeners.length, 1);
  emit({ kind: 'speech_end' });
  assert.deepEqual(seenAfterReattach, ['end'], 'echoSuppressed must reset to false when all listeners detach');
  unsubEndReattached();
  assert.equal(listeners.length, 0);
});

test('liveInstructions pin English by default and forbid self-answering or self-polling while a task runs', () => {
  const text = liveInstructions(null);
  assert.match(text, /English/);
  assert.match(text, /Never switch languages/i);
  assert.match(text, /Never call task_status on your own/i);
});
