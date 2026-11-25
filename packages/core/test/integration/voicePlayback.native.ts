/**
 * Voice playback through the REAL audio engine: real `LiveVoiceInput` + `EngineSubstrate` +
 * `EngineClient` driving an actual `exec-audiod --loopback` child. Only the voice service (a fake
 * socket) is faked: no microphone, network or keys.
 *
 * Regression: a native speech event arriving after the key was released (or echo during the reply)
 * must not flush the speakers or drop reply chunks, because that cuts the reply and the rest then
 * plays mid-sentence, heard as stuttering. Every unique provider chunk must reach the engine once,
 * byte for byte, in order, with no flush. A finite play must also be confirmed by the engine.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { EngineClient } from '../../src/audio/engineClient.js';
import type { EngineEventKind } from '../../src/protocol/engine.js';
import { LiveVoiceInput } from '../../src/voice/live/LiveVoiceInput.js';
import { LINE_END_QUIET_MS } from '../../src/voice/live/Playback.js';
import { LIVE_PLAYOUT_BUFFER_MS } from '../../src/voice-input/liveBinding.js';
import { EngineSubstrate, type EngineLike } from '../../src/voice/realtime/engineSubstrate.js';
import type { PlayFormat } from '../../src/protocol/engine.js';
import { controlFrames, startTask, switchboard, tick } from '../support/liveHarness.js';

const ENGINE_DIR = fileURLToPath(new URL('../../../engine/', import.meta.url));
const MANIFEST = join(ENGINE_DIR, 'Cargo.toml');
const BINARY = join(process.env.CARGO_TARGET_DIR || join(ENGINE_DIR, 'target'), 'debug', 'exec-audiod');
const BUILD_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 30_000;
const CHUNK_BYTES = 4_800; // 100 ms of 24 kHz PCM16 mono
const CHUNK_COUNT = 12;

/** Always builds the real engine; a missing cargo or a failed build fails the suite, never skips it. */
before(async () => {
  if (process.env.EXEC_SKIP_ENGINE_REBUILD === '1' && existsSync(BINARY)) return;
  const env = { ...process.env, PATH: `${join(homedir(), '.cargo', 'bin')}${delimiter}${process.env.PATH ?? ''}` };
  await promisify(execFile)(
    'cargo',
    ['build', '--manifest-path', MANIFEST, '--locked', '--bin', 'exec-audiod'],
    { env, timeout: BUILD_TIMEOUT_MS, maxBuffer: 16 << 20 },
  );
  assert.ok(existsSync(BINARY), `exec-audiod was not built at ${BINARY}`);
}, { timeout: BUILD_TIMEOUT_MS + 5_000 });

/** Distinct, loud, non-repeating audio per chunk, so a lost, duplicated or reordered chunk is visible. */
function providerChunk(index: number): Buffer {
  const out = Buffer.alloc(CHUNK_BYTES);
  for (let i = 0; i < CHUNK_BYTES; i += 2) {
    const sample = ((i / 2) * (index + 3) * 37) % 8_000 - 4_000;
    out.writeInt16LE(sample === 0 ? 4_001 + index : sample, i);
  }
  return out;
}

/** Forwards the real engine's API unchanged while counting what crosses it. */
class CountingEngine implements EngineLike {
  flushes = 0;
  plays = 0;
  delivered: Buffer[] = [];
  playOutcomes: string[] = [];
  private readonly listeners = new Set<(ev: { kind: EngineEventKind }) => void>();

  constructor(private readonly real: EngineClient) {
    real.onEvent((ev) => this.listeners.forEach((listener) => listener(ev)));
  }

  /** A native speech event, injected at a chosen moment on top of the real engine's own. */
  inject(kind: 'speech_start' | 'speech_end'): void {
    this.listeners.forEach((listener) => listener({ kind }));
  }

  onFrame(cb: (pcm: Buffer) => void): () => void { return this.real.onFrame(cb); }

  onEvent(cb: (ev: { kind: EngineEventKind }) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  play(id: number, chunks: AsyncIterable<Buffer>, format: PlayFormat): Promise<void> {
    this.plays += 1;
    const delivered = this.delivered;
    const counted: AsyncIterable<Buffer> = {
      async *[Symbol.asyncIterator]() {
        for await (const chunk of chunks) {
          delivered.push(Buffer.from(chunk));
          yield chunk;
        }
      },
    };
    return this.real.play(id, counted, format).then(
      () => { this.playOutcomes.push('played'); },
      (error: unknown) => { this.playOutcomes.push(error instanceof Error ? error.name : 'error'); throw error; },
    );
  }

  flush(): void {
    this.flushes += 1;
    this.real.flush();
  }
}

async function withEngine(run: (real: EngineClient, errors: Error[]) => Promise<void>): Promise<void> {
  const real = new EngineClient({ binaryPath: BINARY, args: ['--loopback'], handshakeTimeoutMs: 10_000, playedTimeoutMs: 15_000 });
  const errors: Error[] = [];
  real.onError((error) => errors.push(error));
  try {
    await real.start();
    await run(real, errors);
  } finally {
    await real.stop();
  }
}

const within = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

test('the real engine confirms a finite play with a completion receipt', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withEngine(async (real, errors) => {
    async function* finite(): AsyncGenerator<Buffer> {
      for (let index = 0; index < 5; index += 1) yield providerChunk(index);
    }
    await within(real.play(1, finite(), 'pcm24k'), 10_000, 'finite play receipt');
    assert.deepEqual(errors, []);
  });
});

test('the real engine preserves a burst larger than its output ring', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withEngine(async (real, errors) => {
    async function* burst(): AsyncGenerator<Buffer> {
      // Three seconds arrive at once; the native ring stays capped at two.
      for (let index = 0; index < 30; index += 1) yield providerChunk(index);
    }
    await within(real.play(2, burst(), 'pcm24k'), 10_000, 'backpressured burst receipt');
    assert.deepEqual(errors, [], 'temporary pressure must not discard the reply');
  });
});

test('the real engine preserves the measured 7.1-second catch-up burst without saturating its chunk pipe', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withEngine(async (real, errors) => {
    async function* burst(): AsyncGenerator<Buffer> {
      for (let index = 0; index < 71; index += 1) yield providerChunk(index);
    }
    await within(real.play(3, burst(), 'pcm24k'), 15_000, 'catch-up burst receipt');
    assert.deepEqual(errors, [], 'a catch-up burst must be paced before the bounded native chunk pipe');
  });
});

test('a late native speech start/end after the key was released loses and flushes nothing of the reply', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withEngine(async (real, errors) => {
    const engine = new CountingEngine(real);
    const board = switchboard();
    let started = false;
    const input = new LiveVoiceInput({
      substrate: new EngineSubstrate(engine),
      url: 'wss://api.example/v1/voice/live',
      authorization: async () => 'test-token',
      voice: 'marin',
      playoutBufferMs: LIVE_PLAYOUT_BUFFER_MS, // use the same reserve as the actual voice host
      socketFactory: (url) => board.factory(url),
      onSessionStarted: () => { started = true; },
      onSessionEnded: () => undefined,
      onRequest: () => undefined,
      onSpeaking: () => undefined,
      onUnavailable: () => assert.fail('the fake service must start'),
      newId: () => 'sess_integration',
      idleMs: 20_000,
      tailSilenceMs: 300,
      floorGraceMs: 200,
      settleMs: 5,
      retryDelayMs: 1,
    });
    input.start();
    try {
      input.micOpened(false);
      const connectDeadline = Date.now() + 5_000;
      while (!started && Date.now() < connectDeadline) await tick(10);
      assert.equal(started, true, 'the call became ready');
      assert.equal(board.sockets.length, 1, 'one call is dialled');
      input.micClosed();
      const socket = board.sockets[0]!;
      const expected = Array.from({ length: CHUNK_COUNT }, (_, index) => providerChunk(index));

      await tick(30);
      engine.inject('speech_start'); // late: before the reply even starts
      for (const [index, chunk] of expected.entries()) {
        socket.emit({ type: 'session.output_audio.delta', delta: chunk.toString('base64') });
        await tick(25);
        if (index === 3) engine.inject('speech_start'); // late, while the reply is audible
        if (index === 5) engine.inject('speech_end'); // late: must not start a floor grace
        if (index === 8) { engine.inject('speech_start'); engine.inject('speech_end'); }
      }

      const deadline = Date.now() + 5_000;
      while (engine.delivered.length < CHUNK_COUNT && Date.now() < deadline) await tick(20);

      assert.equal(engine.flushes, 0, 'the reply was never flushed');
      assert.equal(engine.plays, 1, 'one gapless segment carried the whole reply');
      assert.equal(engine.delivered.length, CHUNK_COUNT, 'every provider chunk reached the engine exactly once');
      for (const [index, chunk] of expected.entries()) {
        assert.ok(engine.delivered[index]!.equals(chunk), `chunk ${index} arrived byte for byte, in order`);
      }
      assert.deepEqual(engine.playOutcomes, [], 'the segment is still playing, not flushed or failed');
      assert.deepEqual(errors, [], 'the engine reported no trouble');
    } finally {
      await within(input.stop(), 10_000, 'hang up');
    }
  });
});

test('delegation during real-engine playback preserves every provider byte and waits through the reply pause', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withEngine(async (real, errors) => {
    const engine = new CountingEngine(real);
    const board = switchboard();
    const requests: string[] = [];
    let started = false;
    const input = new LiveVoiceInput({
      substrate: new EngineSubstrate(engine),
      url: 'wss://api.example/v1/voice/live',
      authorization: async () => 'test-token',
      voice: 'marin',
      playoutBufferMs: LIVE_PLAYOUT_BUFFER_MS,
      socketFactory: (url) => board.factory(url),
      onSessionStarted: () => { started = true; },
      onSessionEnded: () => undefined,
      onRequest: (task) => requests.push(task.request),
      onSpeaking: () => undefined,
      onUnavailable: () => assert.fail('the fake service must start'),
      newId: () => 'sess_worker_integration',
      idleMs: 20_000,
      tailSilenceMs: 0,
    });
    input.start();
    try {
      input.micOpened(false);
      const connectDeadline = Date.now() + 5_000;
      while (!started && Date.now() < connectDeadline) await tick(10);
      assert.equal(started, true, 'the call became ready');
      input.micClosed();
      const socket = board.sockets[0]!;
      const updates = () => controlFrames(socket).filter((frame) => frame.type === 'session.commentary.append');
      const expected = Array.from({ length: CHUNK_COUNT }, (_, index) => providerChunk(index));
      const send = (packets: readonly Buffer[]) => {
        for (const chunk of packets) socket.emit({ type: 'session.output_audio.delta', delta: chunk.toString('base64') });
      };
      send(expected.slice(0, 6)); // Fill the production reserve; the native device consumes this reply.
      startTask(socket, 'worker', 'Read the README without changing files.');
      await tick(1_200); // The 600ms speaking badge has rested, but this reply is only pausing.
      assert.deepEqual(requests, ['Read the README without changing files.']);
      input.update('worker', 'done', 'The README title is Exec.');
      await tick(50);
      assert.deepEqual(updates(), [], 'worker completion cannot interrupt the unfinished reply');
      await tick(350);
      send(expected.slice(6)); // Resume before the existing 1.5s final-quiet boundary.
      await tick(1_000);
      assert.deepEqual(updates(), [], 'the resumed reply still owns the voice');

      const quietDeadline = Date.now() + LINE_END_QUIET_MS + 1_000;
      while (updates().length === 0 && Date.now() < quietDeadline) await tick(20);
      assert.deepEqual(updates().map((frame) => frame.content), ['The README title is Exec.']);
      // This is the exact stream consumed by EngineClient; the native device resamples it afterward.
      assert.equal(engine.delivered.length, expected.length, 'no provider packet is lost or duplicated');
      assert.ok(Buffer.concat(engine.delivered).equals(Buffer.concat(expected)), 'provider PCM reaches the real engine unchanged and ordered');
      assert.equal(engine.flushes, 0, 'delegation and task completion never flush playback');
      assert.equal(engine.plays, 1, 'one continuous native playback segment carries the reply');
      assert.deepEqual(engine.playOutcomes, [], 'the live segment was not failed or prematurely closed');
      assert.deepEqual(errors, []);
    } finally {
      await within(input.stop(), 10_000, 'hang up');
    }
  });
});
