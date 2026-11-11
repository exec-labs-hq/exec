/** Regressions: hang-up flushes queued speaker audio, unconfirmed PCM is bounded, busy tasks are refused truthfully. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Playback } from '../src/voice/live/Playback.js';
import { TurnGate } from '../src/voice/live/TurnGate.js';
import { LiveCall, type BackendEvent } from '../src/voice/live/LiveCall.js';
import { taskAdmissionOutput } from '../src/voice/live/taskAdmission.js';
import { LIVE_BYTES_PER_MS } from '../src/voice/live/protocol.js';
import { pcm } from './support/liveHarness.js';

function playback() {
  let flushes = 0;
  const p = new Playback({
    substrate: { play: () => undefined, flush: () => { flushes += 1; } },
    onSpeaking: () => undefined,
    lines: { voiceStarted() {}, voiceStopped() {}, interrupted() {} },
    touch: () => undefined,
    onOpen: () => undefined,
  });
  return { p, flushes: () => flushes };
}

test('hanging up flushes speaker audio that is still queued', () => {
  const { p, flushes } = playback();
  p.voice(pcm(8000));
  p.silence();
  assert.equal(flushes(), 1);
});

test('hanging up with nothing recently audible does not flush', () => {
  const { p, flushes } = playback();
  p.silence();
  assert.equal(flushes(), 0);
});

test('moderate noise that never confirms keeps only a bounded amount of audio', () => {
  const gate = new TurnGate();
  gate.open(true, 100_000);
  for (let i = 0; i < 200; i += 1) gate.push(pcm(1500));
  gate.markSpeechDetected();
  gate.push(pcm(1500));
  const total = (gate as unknown as { pendingBytes: number }).pendingBytes;
  assert.ok(total <= 2000 * LIVE_BYTES_PER_MS, `kept ${total} bytes`);
});

test('a refused task is reported as refused, not started', async () => {
  const sayings: string[] = [];
  const call = new LiveCall({ append: (_k, _i, t) => sayings.push(t) }, {
    async *run(_t, signal): AsyncGenerator<BackendEvent> {
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
      yield { type: 'done' };
    },
  }, 1);
  const d = (id: string) => ({ id, offsetMs: 0, request: 'do it', context: [] });
  assert.equal(call.handle(d('a')), 'started');
  assert.equal(call.handle(d('a')), 'duplicate');
  const busy = call.handle(d('b'));
  assert.equal(busy, 'busy');
  assert.equal(taskAdmissionOutput(busy).ok, false);
  assert.equal(taskAdmissionOutput('started').ok, true);
  call.cancelAll();
  await call.whenIdle();
});
