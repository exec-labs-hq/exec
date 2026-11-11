import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pcmPlaybackChunks } from '../src/audio/pcmPlaybackChunks.js';

const live = (): Promise<void> => new Promise(() => undefined);

const settle = async (): Promise<void> => { for (let turn = 0; turn < 16; turn += 1) await Promise.resolve(); };
async function collect(source: AsyncIterable<Buffer>): Promise<Buffer[]> {
  const out: Buffer[] = [];
  for await (const chunk of source) out.push(chunk);
  return out;
}

for (const [format, bytesPerMs] of [['pcm16k', 32], ['pcm24k', 48]] as const) {
  test(`${format} preserves finite PCM across odd source boundaries and large chunks`, async () => {
    const expected = Buffer.from(Array.from({ length: bytesPerMs * 250 }, (_, index) => index % 256));
    async function* source() {
      yield Buffer.alloc(0);
      yield expected.subarray(0, 1);
      yield expected.subarray(1, 4);
      yield expected.subarray(4);
    }
    const out = await collect(pcmPlaybackChunks(source(), format, live()));
    assert.ok(Buffer.concat(out).equals(expected), 'concatenated provider bytes stay unchanged and ordered');
    assert.ok(out.every((chunk) => chunk.length > 0 && chunk.length <= bytesPerMs * 100));
  });

  test(`${format} bounds lookahead by audio duration rather than source chunk size`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    async function* source() { yield Buffer.alloc(bytesPerMs * 2_000, 1); }
    const stream = pcmPlaybackChunks(source(), format, live());
    try {
      for (let index = 0; index < 7; index += 1) assert.equal((await stream.next()).value?.length, bytesPerMs * 100);
      let released = false;
      const next = stream.next().then((value) => { released = true; return value; });
      await settle();
      now = 99; t.mock.timers.tick(99); await settle();
      assert.equal(released, false, 'an eighth 100ms block cannot exceed 700ms lookahead');
      now = 100; t.mock.timers.tick(1); await settle();
      assert.equal((await next).value?.length, bytesPerMs * 100);
    } finally {
      await stream.return(undefined);
    }
  });
}

test('tiny synchronous chunks yield to the event loop and are coalesced without losing bytes', async () => {
  let pulls = 0;
  let atTimer = -1;
  const timer = setTimeout(() => { atTimer = pulls; }, 0);
  async function* source() {
    for (let index = 0; index < 4_800; index += 1) { pulls += 1; yield Buffer.from([index % 256]); }
  }
  try {
    const out = await collect(pcmPlaybackChunks(source(), 'pcm24k', live()));
    assert.ok(atTimer > 0 && atTimer <= 256, `microtasks yielded after ${atTimer} source reads`);
    assert.ok(out.length < 300, 'tiny writes cannot each occupy a native chunk slot');
    assert.ok(Buffer.concat(out).equals(Buffer.from(Array.from({ length: 4_800 }, (_, index) => index % 256))));
  } finally {
    clearTimeout(timer);
  }
});

test('terminal playback cancellation settles while pacing is waiting, without advancing its timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(performance, 'now', () => 0);
  let finish!: () => void;
  const terminal = new Promise<void>((resolve) => { finish = resolve; });
  let pulls = 0;
  let closed = false;
  async function* source() {
    try {
      for (let index = 0; index < 30; index += 1) { pulls += 1; yield Buffer.alloc(4_800, 1); }
    } finally { closed = true; }
  }
  const stream = pcmPlaybackChunks(source(), 'pcm24k', terminal);
  for (let index = 0; index < 7; index += 1) assert.equal((await stream.next()).done, false);
  const waiting = stream.next();
  await settle();
  finish();
  assert.equal((await waiting).done, true, 'flush wins without waiting for the paced block');
  t.mock.timers.tick(100);
  await settle();
  assert.equal(pulls, 8, 'no additional source chunks are read after cancellation');
  assert.equal(closed, true, 'the source is closed when playback is cancelled');
});

test('a short live block is released after a bounded wait even while its source stays open', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  let finish!: () => void;
  const open = new Promise<void>((resolve) => { finish = resolve; });
  const expected = Buffer.alloc(480, 1);
  async function* source() { yield expected; await open; }
  const stream = pcmPlaybackChunks(source(), 'pcm24k', live());
  const waiting = stream.next();
  await settle();
  now = 10; t.mock.timers.tick(10); await settle();
  assert.ok((await waiting).value?.equals(expected));
  finish();
  assert.equal((await stream.next()).done, true);
});
