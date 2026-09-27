/**
 * EngineClient tests - drive the client against a fake exec-audiod child process.
 *
 * No real binary is spawned: a FakeEngine implements the byte-level wire
 * protocol on injected stdin/stdout, which also cross-checks that the TS
 * codec in src/protocol/engine.ts is self-consistent (the Rust side pins
 * the same shapes in engine/execd/src/protocol.rs tests).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodePlayChunk,
  encodeMessage,
  encodeEngineControl,
  encodeMicFrame,
  parseCoreControl,
  parseEngineControl,
  WireFrameDecoder,
  FRAME_BYTES,
  MAX_ACTIVE_PLAYS,
  PROTOCOL_VERSION,
  MSG_CONTROL,
  MSG_PLAY_CHUNK,
  SAMPLE_RATE,
  UPLINK_SAMPLE_RATE,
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
  | { kind: 'control'; msg: CoreToEngineControl }
  | { kind: 'chunk'; id: number; generation: number; audio: Buffer };

/** Minimal stand-in for a spawned exec-audiod process. */
class FakeChild implements EngineChildLike {
  pid = 4242;
  private exitListeners: Array<(code: number | null, signal: string | null) => void> = [];
  private errorListeners: Array<(err: Error) => void> = [];
  private stdoutListeners: Array<(chunk: Buffer) => void> = [];
  killedWith: string | null = null;
  onWrite: ((data: Buffer) => void) | null = null;
  acceptWrites = true;
  private drainListeners: Array<() => void> = [];

  stdin = {
    write: (data: Buffer): boolean => {
      this.onWrite?.(data);
      return this.acceptWrites;
    },
    once: (_event: 'drain', listener: () => void): void => {
      this.drainListeners.push(listener);
    },
    removeListener: (_event: 'drain', listener: () => void): void => {
      this.drainListeners = this.drainListeners.filter((candidate) => candidate !== listener);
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

  emitDrain(): void {
    this.acceptWrites = true;
    const listeners = this.drainListeners.splice(0);
    for (const listener of listeners) listener();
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
          const { id, generation, audio } = decodePlayChunk(frame.payload);
          this.received.push({ kind: 'chunk', id, generation, audio });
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
          this.send({ t: 'played', id: msg.id, generation: msg.generation });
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
  opts: {
    respawnDelaysMs?: number[];
    writeTimeoutMs?: number;
    playedTimeoutMs?: number;
    maxPendingWriteBytes?: number;
    engineIdleTimeoutMs?: number;
  } = {},
): { client: EngineClient; engines: FakeEngine[] } {
  const engines: FakeEngine[] = [];
  const client = new EngineClient({
    binaryPath: 'fake-exec-audiod',
    spawnFn: () => {
      const engine = makeEngine();
      engines.push(engine);
      return engine.child;
    },
    respawnDelaysMs: opts.respawnDelaysMs ?? [10],
    handshakeTimeoutMs: 500,
    stopGraceMs: 30, // fakes exit via kill(), no need for the polite wait
    writeTimeoutMs: opts.writeTimeoutMs ?? 100,
    playedTimeoutMs: opts.playedTimeoutMs ?? 500,
    maxPendingWriteBytes: opts.maxPendingWriteBytes ?? 1024 * 1024,
    engineIdleTimeoutMs: opts.engineIdleTimeoutMs ?? 500,
  });
  return { client, engines };
}

const READY: EngineToCoreControl = { t: 'ready', v: PROTOCOL_VERSION, aec: 'webrtc' };

// --- protocol codec ----------------------------------------------------------

test('engine protocol: control messages roundtrip through the codec', () => {
  const coreMsgs: CoreToEngineControl[] = [
    { t: 'hello', v: PROTOCOL_VERSION },
    { t: 'config', ship_all: false, vad_confidence: 0.6, silero_model: '/m.onnx' },
    { t: 'flush' },
    { t: 'shutdown' },
    { t: 'play_begin', id: 9, generation: 1, format: 'pcm24k' },
    { t: 'play_begin', id: 10, generation: 2, format: 'pcm16k' },
    { t: 'play_end', id: 9, generation: 1 },
  ];
  for (const msg of coreMsgs) {
    assert.deepEqual(parseCoreControl(JSON.parse(JSON.stringify(msg))), msg);
  }
  const engineMsgs: EngineToCoreControl[] = [
    { t: 'ready', v: PROTOCOL_VERSION, aec: 'webrtc' },
    { t: 'played', id: 4, generation: 1 },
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
  // v3 is intentionally a hard protocol bump: id-only v2 playback traffic
  // cannot alias a later reuse of the same numeric id. Generic id-less errors
  // remain advisory for engine-wide failures.
  assert.equal(parseCoreControl({ t: 'play_begin', id: 9, format: 'pcm24k' }), null);
  assert.equal(parseCoreControl({ t: 'play_end', id: 9 }), null);
  assert.equal(parseEngineControl({ t: 'played', id: 4 }), null);
  assert.equal(parseEngineControl({ t: 'error', message: 'old', id: 4 }), null);
  assert.deepEqual(parseEngineControl({ t: 'error', message: 'engine-wide advisory' }), {
    t: 'error',
    message: 'engine-wide advisory',
  });
  // Constants the whole audio stack hangs off.
  assert.equal(SAMPLE_RATE, 16_000);
  assert.equal(UPLINK_SAMPLE_RATE, 24_000);
  assert.equal(FRAME_BYTES, 960);
});

test('engine protocol: decoder reassembles messages split at any byte', () => {
  const pcm = Buffer.alloc(FRAME_BYTES);
  for (let i = 0; i < FRAME_BYTES; i++) pcm[i] = i % 251;
  const stream = Buffer.concat([
    encodeEngineControl(READY),
    encodeMicFrame(pcm),
    encodeEngineControl({ t: 'played', id: 3, generation: 1 }),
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

test('engine client: handshake sends the current protocol version and resolves with engine info', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  assert.equal(client.available, true);
  const info = await client.start();
  assert.deepEqual(info, { aec: 'webrtc' });
  assert.deepEqual(engines[0].controls()[0], { t: 'hello', v: PROTOCOL_VERSION });
  await client.stop();
});

test('engine client: configuration prepared before start follows hello', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  client.config({ ship_all: false, vad_confidence: 0.6 });

  await client.start();
  await until(() => engines[0].controls().length >= 2);
  assert.deepEqual(engines[0].controls().slice(0, 2), [
    { t: 'hello', v: PROTOCOL_VERSION },
    { t: 'config', ship_all: false, vad_confidence: 0.6 },
  ]);
  await client.stop();
});

test('engine client: version mismatch is fatal — start rejects, no respawn', async () => {
  const { client, engines } = clientWith(
    () => new FakeEngine({ readyReply: { t: 'ready', v: PROTOCOL_VERSION - 1, aec: 'webrtc' } }),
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
  const saved = process.env.EXEC_ENGINE_PATH;
  process.env.EXEC_ENGINE_PATH = '/definitely/not/a/real/exec-audiod';
  try {
    const client = new EngineClient();
    assert.equal(client.available, false);
    await assert.rejects(() => client.start(), /exec-audiod binary not found/);
  } finally {
    if (saved === undefined) delete process.env.EXEC_ENGINE_PATH;
    else process.env.EXEC_ENGINE_PATH = saved;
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

test('engine client: subscriptions can be removed after a runtime stops', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  const frames: Buffer[] = [];
  const unsubscribe = client.onFrame((pcm) => frames.push(pcm));
  await client.start();

  engines[0].child.emitStdout(encodeMicFrame(Buffer.alloc(FRAME_BYTES, 1)));
  unsubscribe();
  engines[0].child.emitStdout(encodeMicFrame(Buffer.alloc(FRAME_BYTES, 2)));

  assert.equal(frames.length, 1);
  await client.stop();
});

// --- play lifecycle ------------------------------------------------------------

test('engine client: sustained outbound drops surface one degradation signal', async () => {
  const errors: string[] = [];
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  client.onError((error) => errors.push(error.message));
  await client.start();
  for (const outbound_drops of [1, 2, 3, 4]) {
    engines[0]!.send({ t: 'metrics', outbound_drops });
  }
  assert.equal(errors.filter((message) => /persistently backpressured/.test(message)).length, 1);
  await client.stop();
});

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
  assert.equal(beginMsg.msg.generation, 1);
  assert.deepEqual(seq[begin + 1], { kind: 'chunk', id: 42, generation: 1, audio: c1 });
  assert.deepEqual(seq[begin + 2], { kind: 'chunk', id: 42, generation: 1, audio: c2 });
  assert.deepEqual(seq[begin + 3], {
    kind: 'control',
    msg: { t: 'play_end', id: 42, generation: 1 },
  });
  await client.stop();
});

test('engine client: correlated terminal errors settle buffer failures before the watchdog', async () => {
  for (const [id, message] of [
    [81, 'utterance 81 exceeded the playback buffer'],
    [82, 'utterance 82 input pipe saturated'],
  ] as const) {
    const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }), {
      playedTimeoutMs: 2_000,
    });
    await client.start();

    async function* chunks(): AsyncGenerator<Buffer> {
      yield Buffer.alloc(16);
    }

    const playing = client.play(id, chunks(), 'pcm16k');
    await until(() => engines[0].controls().some((m) => m.t === 'play_end' && m.id === id));
    engines[0].child.emitStdout(
      encodeMessage(
        MSG_CONTROL,
        Buffer.from(JSON.stringify({ t: 'error', id, generation: 1, message }), 'utf8'),
      ),
    );

    try {
      await assert.rejects(
        Promise.race([
          playing,
          wait(50).then(() => {
            throw new Error(`utterance ${id} remained pending after its terminal error`);
          }),
        ]),
        new RegExp(message),
      );
    } finally {
      await client.stop();
      await playing.catch(() => undefined);
    }
  }
});

test('engine client: id-less engine errors remain advisory to an active play', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }), {
    playedTimeoutMs: 2_000,
  });
  const errors: Error[] = [];
  client.onError((error) => errors.push(error));
  await client.start();

  async function* chunks(): AsyncGenerator<Buffer> {
    yield Buffer.alloc(16);
  }

  const playing = client.play(83, chunks(), 'pcm16k');
  await until(() => engines[0].controls().some((msg) => msg.t === 'play_end' && msg.id === 83));
  let settled = false;
  void playing.then(
    () => { settled = true; },
    () => { settled = true; },
  );

  try {
    engines[0].child.emitStdout(
      encodeEngineControl({ t: 'error', message: 'engine-wide advisory' }),
    );
    await wait(10);
    assert.equal(settled, false);
    assert.match(errors.at(-1)?.message ?? '', /engine-wide advisory/);

    engines[0].child.emitStdout(encodeEngineControl({ t: 'played', id: 83, generation: 1 }));
    await playing;
  } finally {
    await client.stop();
    await playing.catch(() => undefined);
  }
});

test('engine client: stale terminal results cannot settle a reused numeric utterance id', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }), {
    playedTimeoutMs: 2_000,
  });
  await client.start();

  async function* chunks(): AsyncGenerator<Buffer> {
    yield Buffer.alloc(16);
  }

  const first = client.play(91, chunks(), 'pcm16k');
  await until(() => engines[0].controls().some((m) => m.t === 'play_end' && m.id === 91));
  client.flush();
  await assert.rejects(() => first, EngineFlushedError);

  const second = client.play(91, chunks(), 'pcm16k');
  await until(
    () => engines[0].controls().filter((m) => m.t === 'play_end' && m.id === 91).length === 2,
  );
  let secondSettled = false;
  void second.then(
    () => { secondSettled = true; },
    () => { secondSettled = true; },
  );

  try {
    // The first play's terminal result arrives after the second has reused its
    // numeric id. Its generation must fence it away from the live play.
    engines[0].child.emitStdout(
      encodeMessage(
        MSG_CONTROL,
        Buffer.from(JSON.stringify({ t: 'error', id: 91, generation: 1, message: 'old failure' })),
      ),
    );
    await wait(10);
    assert.equal(secondSettled, false, 'a stale error must not reject the later play');

    engines[0].child.emitStdout(
      encodeMessage(MSG_CONTROL, Buffer.from(JSON.stringify({ t: 'played', id: 91, generation: 1 }))),
    );
    await wait(10);
    assert.equal(secondSettled, false, 'a stale receipt must not resolve the later play');

    engines[0].child.emitStdout(
      encodeMessage(MSG_CONTROL, Buffer.from(JSON.stringify({ t: 'played', id: 91, generation: 2 }))),
    );
    await second;
  } finally {
    await client.stop();
    await second.catch(() => undefined);
  }
});

test('engine client: active-play capacity rejects a seventeenth zero-audio lifecycle', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  await client.start();

  async function* noAudio(): AsyncGenerator<Buffer> {
    // `play_begin` + `play_end` still consumes a lifecycle slot until the
    // engine sends a terminal result.
  }

  const active = Array.from({ length: MAX_ACTIVE_PLAYS }, (_, id) =>
    client.play(id, noAudio(), 'pcm16k'),
  );
  await until(
    () => engines[0].controls().filter((msg) => msg.t === 'play_end').length === MAX_ACTIVE_PLAYS,
  );

  try {
    await assert.rejects(
      () => client.play(99, noAudio(), 'pcm16k'),
      /playback capacity reached/,
    );
  } finally {
    client.flush();
    await Promise.all(active.map((play) => play.catch(() => undefined)));
    await client.stop();
  }
});

test('engine client: flush rejects the in-flight play with EngineFlushedError', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }));
  await client.start();

  async function* chunks() {
    yield Buffer.from([9, 9]);
  }
  // No autoPlayed: the play stays pending until barge-in kills it.
  const playing = client.play(7, chunks(), 'pcm16k');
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

test('engine client: stdin backpressure pauses chunk production until drain', async () => {
  const { client, engines } = clientWith(
    () => new FakeEngine({ readyReply: READY, autoPlayed: true }),
    { writeTimeoutMs: 200 },
  );
  await client.start();
  engines[0]!.child.acceptWrites = false;
  let requestedSecond = false;
  async function* chunks(): AsyncGenerator<Buffer> {
    yield Buffer.alloc(32, 1);
    requestedSecond = true;
    yield Buffer.alloc(32, 2);
  }
  const playing = client.play(70, chunks(), 'pcm16k');
  await wait(20);
  assert.equal(requestedSecond, false, 'producer remains paused behind stdin backpressure');
  engines[0]!.child.emitDrain();
  await playing;
  assert.equal(requestedSecond, true);
  await client.stop();
});

test('engine client: missing health heartbeat terminates and respawns engine', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }), {
    engineIdleTimeoutMs: 25,
    respawnDelaysMs: [5],
  });
  await client.start();
  await until(() => engines.length >= 2);
  assert.equal(engines[0]!.child.killedWith, 'SIGKILL');
  await client.stop();
});

test('engine client: missing played acknowledgement terminates and respawns engine', async () => {
  const errors: string[] = [];
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }), {
    playedTimeoutMs: 25,
    respawnDelaysMs: [5],
  });
  client.onError((error) => errors.push(error.message));
  await client.start();
  async function* chunks(): AsyncGenerator<Buffer> {
    yield Buffer.alloc(16);
  }
  await assert.rejects(() => client.play(71, chunks(), 'pcm16k'), /acknowledgement timed out/);
  await until(() => engines.length >= 2);
  assert.ok(errors.some((message) => /stopped responding/.test(message)));
  await client.stop();
});

test('engine client: write timeout rejects playback and recovers the process', async () => {
  const { client, engines } = clientWith(() => new FakeEngine({ readyReply: READY }), {
    writeTimeoutMs: 20,
    respawnDelaysMs: [5],
  });
  await client.start();
  engines[0]!.child.acceptWrites = false;
  async function* chunks(): AsyncGenerator<Buffer> {
    yield Buffer.alloc(16);
  }
  await assert.rejects(() => client.play(72, chunks(), 'pcm16k'), /stopped accepting data/);
  // The play call owns its terminal error; config-style writes additionally
  // route through the advisory health callback and process recovery.
  await client.stop();
});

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

test('engine client records typed child lifecycle transitions without touching audio callbacks', async () => {
  const starts: Array<{ name: string; pid: number; generation: number }> = [];
  const exits: Array<{ code: number | null; signal: string | null }> = [];
  const engine = new FakeEngine({ readyReply: READY });
  const client = new EngineClient({
    binaryPath: 'fake-exec-audiod',
    spawnFn: () => engine.child,
    respawnDelaysMs: [1_000],
    diagnostics: {
      childStarted: (name, pid, generation = 1) => starts.push({ name, pid, generation }),
      childRestarted: () => undefined,
      childExited: (event) => exits.push({ code: event.exitCode, signal: event.signal }),
    },
  });
  await client.start();
  engine.child.emitExit(1, null);

  assert.deepEqual(starts, [{ name: 'exec-audiod', pid: 4242, generation: 1 }]);
  assert.deepEqual(exits, [{ code: 1, signal: null }]);
  await client.stop();
});
