/**
 * EngineClient tests — drive the client against a fake voxd child process.
 *
 * No real binary is spawned: a FakeEngine implements the byte-level wire
 * protocol on injected stdin/stdout, which also cross-checks that the TS
 * codec in src/protocol/engine.ts is self-consistent (the Rust side pins
 * the same shapes in engine/voxd/src/protocol.rs tests).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodePlayChunk,
  encodeEngineControl,
  encodeMicFrame,
  parseCoreControl,
  parseEngineControl,
  WireFrameDecoder,
  FRAME_BYTES,
  MSG_CONTROL,
  MSG_PLAY_CHUNK,
  SAMPLE_RATE,
  type CoreToEngineControl,
  type EngineToCoreControl,
} from '../src/protocol/engine.js';
import {
  EngineClient,
  EngineFlushedError,
  type EngineChildLike,
} from '../src/audio/engineClient.js';

// --- fake engine ------------------------------------------------------------

type Received =
  { kind: 'control'; msg: CoreToEngineControl } | { kind: 'chunk'; id: number; audio: Buffer };

/** Minimal stand-in for a spawned voxd process. */
class FakeChild implements EngineChildLike {
  private exitListeners: Array<(code: number | null, signal: string | null) => void> = [];
  private errorListeners: Array<(err: Error) => void> = [];
  private stdoutListeners: Array<(chunk: Buffer) => void> = [];
  killedWith: string | null = null;
  onWrite: ((data: Buffer) => void) | null = null;

  stdin = {
    write: (data: Buffer): boolean => {
      this.onWrite?.(data);
      return true;
    },
  };

  stdout = {
    on: (_event: 'data', listener: (chunk: Buffer) => void): void => {
      this.stdoutListeners.push(listener);
    },
  };

  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  on(
    event: 'exit' | 'error',
    listener: ((code: number | null, signal: string | null) => void) | ((err: Error) => void),
  ): void {
    if (event === 'exit') {
      this.exitListeners.push(listener as (code: number | null, signal: string | null) => void);
    } else {
      this.errorListeners.push(listener as (err: Error) => void);
    }
  }

  kill(signal?: NodeJS.Signals): boolean {
    this.killedWith = signal ?? 'SIGTERM';
    // A real killed process exits shortly after; emulate that so stop()'s
    // wait-for-exit resolves in tests.
    this.emitExit(null, this.killedWith);
    return true;
  }

  emitStdout(buf: Buffer): void {
    for (const cb of this.stdoutListeners) cb(buf);
  }

  emitExit(code: number | null, signal: string | null = null): void {
    for (const cb of this.exitListeners) cb(code, signal);
  }
}

/** Speaks the wire protocol over a FakeChild and records what it receives. */
class FakeEngine {
  readonly child = new FakeChild();
  readonly received: Received[] = [];
  private decoder = new WireFrameDecoder();

  constructor(
    opts: {
      /** Reply to hello with this ready message (omit = stay silent). */
      readyReply?: EngineToCoreControl;
      /** Reply played after each play_end automatically. */
      autoPlayed?: boolean;
    } = {},
  ) {
    this.child.onWrite = (data) => {
      for (const frame of this.decoder.push(data)) {
        if (frame.type === MSG_PLAY_CHUNK) {
          const { id, audio } = decodePlayChunk(frame.payload);
          this.received.push({ kind: 'chunk', id, audio });
          continue;
        }
        assert.equal(frame.type, MSG_CONTROL, 'client only writes control + play chunks');
        const msg = parseCoreControl(JSON.parse(frame.payload.toString('utf8')));
        assert.ok(msg, `client wrote unparseable control: ${frame.payload.toString('utf8')}`);
        this.received.push({ kind: 'control', msg });
        if (msg.t === 'hello' && opts.readyReply) {
          this.send(opts.readyReply);
        }
        if (msg.t === 'play_end' && opts.autoPlayed) {
          this.send({ t: 'played', id: msg.id });
        }
      }
    };
  }

  send(msg: EngineToCoreControl): void {
    this.child.emitStdout(encodeEngineControl(msg));
  }

  controls(): CoreToEngineControl[] {
    return this.received.flatMap((r) => (r.kind === 'control' ? [r.msg] : []));
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(cond: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await wait(5);
  }
}

function clientWith(
  makeEngine: () => FakeEngine,
  opts: { respawnDelaysMs?: number[] } = {},
): { client: EngineClient; engines: FakeEngine[] } {
  const engines: FakeEngine[] = [];
  const client = new EngineClient({
    binaryPath: 'fake-voxd',
    spawnFn: () => {
      const engine = makeEngine();
      engines.push(engine);
      return engine.child;
    },
    respawnDelaysMs: opts.respawnDelaysMs ?? [10],
    handshakeTimeoutMs: 500,
    stopGraceMs: 30, // fakes exit via kill(), no need for the polite wait
  });
  return { client, engines };
}

const READY: EngineToCoreControl = { t: 'ready', v: 1, aec: 'webrtc' };

// --- protocol codec ----------------------------------------------------------

test('engine protocol: control messages roundtrip through the codec', () => {
  const coreMsgs: CoreToEngineControl[] = [
    { t: 'hello', v: 1 },
    { t: 'config', ship_all: false, vad_confidence: 0.6, silero_model: '/m.onnx' },
    { t: 'flush' },
    { t: 'shutdown' },
    { t: 'play_begin', id: 9, format: 'mp3' },
    { t: 'play_begin', id: 10, format: 'pcm16k' },
    { t: 'play_end', id: 9 },
  ];
  for (const msg of coreMsgs) {
    assert.deepEqual(parseCoreControl(JSON.parse(JSON.stringify(msg))), msg);
  }
  const engineMsgs: EngineToCoreControl[] = [
    { t: 'ready', v: 1, aec: 'webrtc' },
    { t: 'played', id: 4 },
    { t: 'devices', input: 'Mic', output: 'Speakers' },
    { t: 'error', message: 'boom' },
    { t: 'metrics', frames_captured: 3, ring_ms: 80 },
    { t: 'event', kind: 'turn_end', confidence: 0.9 },
    {
      t: 'event',
      kind: 'speech_start',
      mic_rms: 0.12,
      far_rms: 0.08,
      aec_rms: 0.03,
      echo_correlation: 0.72,
    },
  ];
  for (const msg of engineMsgs) {
    assert.deepEqual(parseEngineControl(JSON.parse(JSON.stringify(msg))), msg);
  }
  // Unknown discriminants are rejected, not guessed at.
  assert.equal(parseEngineControl({ t: 'mystery' }), null);
  assert.equal(parseCoreControl({ t: 'mystery' }), null);
  // Constants the whole audio stack hangs off.
  assert.equal(SAMPLE_RATE, 16_000);
  assert.equal(FRAME_BYTES, 640);
});

test('engine protocol: decoder reassembles messages split at any byte', () => {
  const pcm = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i++) pcm[i] = i % 251;
  const stream = Buffer.concat([
    encodeEngineControl(READY),
    encodeMicFrame(pcm),
    encodeEngineControl({ t: 'played', id: 3 }),
  ]);
  // Worst case: one byte at a time.
  const decoder = new WireFrameDecoder();
  const frames = [];
  for (const byte of stream) {
    frames.push(...decoder.push(Buffer.from([byte])));
  }
  assert.equal(frames.length, 3);
  assert.equal(frames[0].type, MSG_CONTROL);
  assert.equal(frames[1].type, 0x02);
  assert.deepEqual(frames[1].payload, pcm);
  assert.equal(JSON.parse(frames[2].payload.toString('utf8')).id, 3);
});

// --- handshake ---------------------------------------------------------------

test('engine client: handshake sends hello v1 and resolves with engine info', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  assert.equal(client.available, true);
  const info = await client.start();
  assert.deepEqual(info, { aec: 'webrtc' });
  assert.deepEqual(engines[0].controls()[0], { t: 'hello', v: 1 });
  await client.stop();
});

test('engine client: version mismatch is fatal — start rejects, no respawn', async () => {
  const { client, engines } = clientWith(
    () => new FakeEngine({ readyReply: { t: 'ready', v: 2, aec: 'webrtc' } }),
  );
  const errors: Error[] = [];
  client.onError((e) => errors.push(e));
  await assert.rejects(() => client.start(), /protocol mismatch/);
  assert.equal(engines[0].child.killedWith, 'SIGKILL');
  await wait(60); // longer than the 10 ms respawn delay
  assert.equal(engines.length, 1, 'a mismatched engine must not be respawned');
  assert.ok(errors.some((e) => /protocol mismatch/.test(e.message)));
});

test('engine client: missing binary makes start reject and available false', async () => {
  const saved = process.env.VOX_ENGINE_PATH;
  process.env.VOX_ENGINE_PATH = '/definitely/not/a/real/voxd';
  try {
    const client = new EngineClient();
    assert.equal(client.available, false);
    await assert.rejects(() => client.start(), /voxd binary not found/);
  } finally {
    if (saved === undefined) delete process.env.VOX_ENGINE_PATH;
    else process.env.VOX_ENGINE_PATH = saved;
  }
});

// --- frames -------------------------------------------------------------------

test('engine client: mic frames reach onFrame intact, even split across chunks', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  const frames: Buffer[] = [];
  client.onFrame((pcm) => frames.push(pcm));
  await client.start();

  const pcm = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i++) pcm[i] = (i * 7) % 256;
  const wire = encodeMicFrame(pcm);
  // Deliver in two arbitrary slices to exercise stream reassembly.
  engines[0].child.emitStdout(wire.subarray(0, 100));
  engines[0].child.emitStdout(wire.subarray(100));

  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], pcm);
  assert.equal(frames[0].length, FRAME_BYTES);
  await client.stop();
});

// --- play lifecycle ------------------------------------------------------------

test('engine client: play streams begin/chunks/end and resolves on played', async () => {
  const { client, engines } = clientWith(
    () => new FakeEngine({ readyReply: READY, autoPlayed: true }),
  );
  await client.start();

  const c1 = Buffer.from([1, 2, 3, 4]);
  const c2 = Buffer.from([5, 6]);
  async function* chunks() {
    yield c1;
    yield c2;
  }
  await client.play(42, chunks(), 'pcm16k');

  const seq = engines[0].received;
  const begin = seq.findIndex(
    (r) => r.kind === 'control' && r.msg.t === 'play_begin' && r.msg.id === 42,
  );
  assert.ok(begin >= 0, 'play_begin sent');
  const beginMsg = seq[begin];
  assert.ok(beginMsg.kind === 'control' && beginMsg.msg.t === 'play_begin');
  assert.equal(beginMsg.msg.format, 'pcm16k');
  assert.deepEqual(seq[begin + 1], { kind: 'chunk', id: 42, audio: c1 });
  assert.deepEqual(seq[begin + 2], { kind: 'chunk', id: 42, audio: c2 });
  assert.deepEqual(seq[begin + 3], { kind: 'control', msg: { t: 'play_end', id: 42 } });
  await client.stop();
});

test('engine client: flush rejects the in-flight play with EngineFlushedError', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  await client.start();

  async function* chunks() {
    yield Buffer.from([9, 9]);
  }
  // No autoPlayed: the play stays pending until barge-in kills it.
  const playing = client.play(7, chunks(), 'mp3');
  await until(() => engines[0].controls().some((m) => m.t === 'play_end' && m.id === 7));
  client.flush();
  await assert.rejects(() => playing, EngineFlushedError);
  assert.ok(
    engines[0].controls().some((m) => m.t === 'flush'),
    'flush control reached the engine',
  );
  await client.stop();
});

// --- crash + respawn -----------------------------------------------------------

test('engine client: crash rejects plays, surfaces onError, respawns with config', async () => {
  const { client, engines } = clientWith(
    () => new FakeEngine({ readyReply: READY, autoPlayed: true }),
  );
  const errors: Error[] = [];
  client.onError((e) => errors.push(e));
  await client.start();
  client.config({ vad_confidence: 0.7 });

  async function* silence() {
    yield Buffer.alloc(320);
  }
  const playing = client.play(1, silence(), 'pcm16k');
  // Swallow the played auto-reply by crashing before it happens: kill the
  // engine as soon as play_begin arrives (before play_end processing).
  engines[0].child.emitExit(1);
  await assert.rejects(() => playing, /dropped|exited/);
  assert.ok(
    errors.some((e) => /exited/.test(e.message)),
    'crash surfaced via onError',
  );

  // Backoff (10 ms) elapses → a fresh engine spawns and handshakes.
  await until(() => engines.length === 2);
  await until(() => engines[1].controls().some((m) => m.t === 'hello'));
  const cfg = engines[1]
    .controls()
    .find((m): m is { t: 'config'; vad_confidence: number } => m.t === 'config');
  assert.ok(cfg, 'accumulated config re-sent after respawn');
  assert.equal(cfg.vad_confidence, 0.7);

  // The respawned engine is fully usable.
  await until(() => engines.length === 2 && engines[1].controls().length >= 2);
  async function* more() {
    yield Buffer.from([1]);
  }
  await client.play(2, more(), 'pcm16k');
  await client.stop();
});

test('engine client: stop shuts down politely and never respawns', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  await client.start();
  const stopping = client.stop();
  // The fake engine honors shutdown by exiting.
  await until(() => engines[0].controls().some((m) => m.t === 'shutdown'));
  engines[0].child.emitExit(0);
  await stopping;
  await wait(40); // outlive the 10 ms respawn ladder
  assert.equal(engines.length, 1, 'no respawn after intentional stop');
});
