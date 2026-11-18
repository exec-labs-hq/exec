/**
 * REV-012: the audio a person speaks reaches the dictation socket byte for byte, whatever the
 * timing of the socket becoming ready. Frames are slices of one waveform, so a lost, duplicated
 * or reordered frame changes the delivered stream and the first sample is the onset of speech.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LazyDictationSession, type DialedDictation } from '../src/voice-input/lazyDictationBuffer.js';

const FRAME_BYTES = 640; // 20 ms of 16 kHz PCM16, the engine's frame size
const FRAMES = 12;

/** One continuous 1 kHz waveform, so any gap or repeat is visible in the bytes. */
const waveform = (() => {
  const pcm = Buffer.alloc(FRAME_BYTES * FRAMES);
  for (let i = 0; i < pcm.length / 2; i += 1) {
    pcm.writeInt16LE(Math.round(12_000 * Math.sin((2 * Math.PI * 1000 * i) / 16_000)) || 1, i * 2);
  }
  return pcm;
})();
const slice = (n: number) => waveform.subarray(n * FRAME_BYTES, (n + 1) * FRAME_BYTES);

class Substrate {
  listeners = new Set<(pcm: Buffer) => void>();
  onFrame(callback: (pcm: Buffer) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }
  emit(pcm: Buffer): void {
    for (const listener of [...this.listeners]) listener(pcm);
  }
}

/** A socket that records every byte it is given, and also owns the live feed once it is ready. */
class Socket implements DialedDictation {
  received: Buffer[] = [];
  ready!: () => void;
  start = () => new Promise<void>((resolve) => { this.ready = resolve; });
  stop = async () => undefined;
  bargeIn = () => undefined;
  discardPending = () => undefined;
  sendAudio = (pcm: Buffer) => { this.received.push(Buffer.from(pcm)); };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function speak(readyAfterFrames: number): Promise<{ delivered: Buffer; first: Buffer | undefined }> {
  const substrate = new Substrate();
  const socket = new Socket();
  const lazy = new LazyDictationSession({
    substrate,
    makeSession: () => socket,
    onUnavailable: () => assert.fail('the session must not fail'),
    readinessDeadlineMs: 5_000,
  });
  await lazy.start();
  for (let n = 0; n < FRAMES; n += 1) {
    if (n === readyAfterFrames) {
      socket.ready();
      // Speech keeps arriving while the drain is still scheduled: the hardest moment.
      substrate.emit(slice(n));
      await tick();
      continue;
    }
    substrate.emit(slice(n));
    // After the handover the real session owns the live feed, as the product wires it.
    if (substrate.listeners.size === 0 && n > readyAfterFrames) socket.sendAudio(slice(n));
  }
  await tick();
  return { delivered: Buffer.concat(socket.received), first: socket.received[0] };
}

for (const readyAfter of [1, 2, 5, FRAMES - 1]) {
  test(`speech is delivered whole when the socket is ready after ${readyAfter} frames`, async () => {
    const { delivered, first } = await speak(readyAfter);
    assert.equal(delivered.length, waveform.length, 'no frame is lost or repeated');
    assert.ok(delivered.equals(waveform), 'every sample arrives in order');
    assert.ok(first?.equals(slice(0)), 'the first frame is the onset of the words, not a later one');
  });
}
