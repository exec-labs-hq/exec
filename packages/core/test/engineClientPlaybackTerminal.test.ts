import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { EngineClient, EngineFlushedError, EnginePlaybackError } from '../src/audio/engineClient.js';
import type { EngineChildLike } from '../src/audio/engineProcess.js';
import {
  encodeEngineControl,
  MSG_CONTROL,
  MSG_PLAY_CHUNK,
  PROTOCOL_VERSION,
  WireFrameDecoder,
  type CoreToEngineControl,
} from '../src/protocol/engine.js';
import { EngineSubstrate } from '../src/voice/realtime/engineSubstrate.js';

class PlaybackChild extends EventEmitter implements EngineChildLike {
  readonly stdout = new EventEmitter();
  readonly controls: CoreToEngineControl[] = [];
  chunkWrites = 0;
  private readonly decoder = new WireFrameDecoder();
  readonly stdin = {
    write: (data: Buffer): boolean => {
      for (const frame of this.decoder.push(data)) {
        if (frame.type === MSG_PLAY_CHUNK) {
          this.chunkWrites++;
          continue;
        }
        assert.equal(frame.type, MSG_CONTROL);
        const msg = JSON.parse(frame.payload.toString()) as CoreToEngineControl;
        this.controls.push(msg);
        if (msg.t === 'hello') {
          this.stdout.emit('data', encodeEngineControl({ t: 'ready', v: PROTOCOL_VERSION, aec: 'none' }));
        }
        if (msg.t === 'shutdown') this.emit('exit', 0, null);
      }
      return true;
    },
  };

  fail(): void {
    const begin = this.controls.find((msg) => msg.t === 'play_begin');
    assert.ok(begin?.t === 'play_begin');
    this.stdout.emit('data', encodeEngineControl({
      t: 'error', id: begin.id, generation: begin.generation, message: 'playback buffer stalled',
    }));
  }

  kill(): boolean {
    this.emit('exit', null, 'SIGKILL');
    return true;
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function setup() {
  const child = new PlaybackChild();
  const client = new EngineClient({
    binaryPath: 'fake-exec-audiod', spawnFn: () => child,
    handshakeTimeoutMs: 500, engineIdleTimeoutMs: 5_000, stopGraceMs: 10,
  });
  return { child, client };
}

function waitingSource(cleanupRejects = false) {
  const next = deferred<IteratorResult<Buffer>>();
  let requested = false;
  let returns = 0;
  const source: AsyncIterable<Buffer> = {
    [Symbol.asyncIterator]: () => ({
      next: () => { requested = true; return next.promise; },
      return: () => {
        returns++;
        return cleanupRejects
          ? Promise.reject(new Error('producer cleanup failed'))
          : new Promise<IteratorResult<Buffer>>(() => undefined);
      },
    }),
  };
  return { source, next, get requested() { return requested; }, get returns() { return returns; } };
}

async function settlesWithoutMoreAudio(play: Promise<void>): Promise<unknown> {
  const timeout = Symbol('still waiting for upstream');
  let timer: NodeJS.Timeout | undefined;
  try {
    const outcome = await Promise.race([
      play.then(() => undefined, (error: unknown) => error),
      new Promise<symbol>((resolve) => { timer = setTimeout(() => resolve(timeout), 100); }),
    ]);
    assert.notEqual(outcome, timeout, 'native terminal must settle while producer is waiting');
    return outcome;
  } finally {
    clearTimeout(timer);
  }
}

test('native playback failure settles waiting producer and never writes its late chunk', async (t) => {
  const { child, client } = setup();
  t.after(() => client.stop());
  await client.start();
  const input = waitingSource();
  const playing = client.play(1, input.source, 'pcm24k');
  await tick();
  assert.equal(input.requested, true);
  child.fail();
  try {
    assert.ok(await settlesWithoutMoreAudio(playing) instanceof EnginePlaybackError);
    assert.equal(input.returns, 1, 'producer receives cancellation without awaiting its return');
  } finally {
    input.next.resolve({ done: false, value: Buffer.from([1, 2]) });
    void playing.catch(() => undefined);
  }
  await tick();
  assert.equal(child.chunkWrites, 0);
  assert.equal(child.controls.some((msg) => msg.t === 'play_end'), false);
});

test('flush settles waiting producer and handles late producer and cleanup rejections', async (t) => {
  const { child, client } = setup();
  t.after(() => client.stop());
  await client.start();
  const input = waitingSource(true);
  const playing = client.play(1, input.source, 'pcm16k');
  await tick();
  client.flush();
  try {
    assert.ok(await settlesWithoutMoreAudio(playing) instanceof EngineFlushedError);
    assert.equal(input.returns, 1);
  } finally {
    input.next.reject(new Error('late producer failure'));
    await playing.catch(() => undefined);
  }
  await tick();
  assert.equal(child.chunkWrites, 0);
});

test('upstream failure still closes native playback and preserves the source error', async (t) => {
  const { child, client } = setup();
  t.after(() => client.stop());
  await client.start();
  const sourceError = new Error('audio producer failed');
  const source: AsyncIterable<Buffer> = {
    [Symbol.asyncIterator]: () => ({ next: async () => { throw sourceError; } }),
  };
  await assert.rejects(client.play(1, source, 'pcm16k'), (error: unknown) => error === sourceError);
  assert.equal(child.controls.filter((msg) => msg.t === 'play_end').length, 1);
});

test('native terminal wakes the actual substrate queue so later audio opens a new segment', async (t) => {
  const { child, client } = setup();
  const substrate = new EngineSubstrate(client);
  t.after(async () => { substrate.flush(); await client.stop(); });
  await client.start();
  substrate.play(Buffer.alloc(4_800, 1));
  await tick();
  assert.equal(child.chunkWrites, 1);
  child.fail();
  await tick();
  substrate.play(Buffer.alloc(4_800, 2));
  await tick();
  assert.equal(child.controls.filter((msg) => msg.t === 'play_begin').length, 2);
  assert.equal(child.chunkWrites, 2);
});
