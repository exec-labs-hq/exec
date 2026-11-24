/**
 * Input-capture parking through the REAL `exec-audiod --loopback` (REV-013, `EXEC_OPT_CAPTURE_PARK`).
 *
 * With the switch on, a muted and quiet engine parks capture: its mic frame counter stops and a
 * wall-clock heartbeat keeps it alive. Playback still completes while parked (output stays warm
 * and wakes capture first), and an unmute resumes frames. With the switch off the same sequence
 * keeps capturing. Only the environment differs between the two runs.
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

const ENGINE_DIR = fileURLToPath(new URL('../../../engine/', import.meta.url));
const MANIFEST = join(ENGINE_DIR, 'Cargo.toml');
const BINARY = join(process.env.CARGO_TARGET_DIR || join(ENGINE_DIR, 'target'), 'debug', 'exec-audiod');
const BUILD_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 45_000;
const SWITCH = 'EXEC_OPT_CAPTURE_PARK';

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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function withEngine(
  value: string | undefined,
  run: (real: EngineClient, errors: Error[]) => Promise<void>,
): Promise<void> {
  const previous = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = value;
  const real = new EngineClient({ binaryPath: BINARY, args: ['--loopback'], handshakeTimeoutMs: 10_000, playedTimeoutMs: 15_000 });
  const errors: Error[] = [];
  real.onError((error) => errors.push(error));
  try {
    await real.start();
    await run(real, errors);
  } finally {
    await real.stop();
    if (previous === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = previous;
  }
}

/** The frame counter reported by the next `count` consecutive metrics messages. */
function nextCounters(real: EngineClient, count: number, timeoutMs: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const seen: number[] = [];
    const timer = setTimeout(() => { off(); reject(new Error(`only ${seen.length} metrics in ${timeoutMs} ms`)); }, timeoutMs);
    const off = real.onMetrics((metrics) => {
      seen.push(metrics.frames_captured ?? -1);
      if (seen.length === count) { clearTimeout(timer); off(); resolve(seen); }
    });
  });
}

async function* oneSecondOfAudio(): AsyncGenerator<Buffer> {
  for (let index = 0; index < 10; index += 1) {
    const chunk = Buffer.alloc(4_800);
    for (let i = 0; i < chunk.length; i += 2) chunk.writeInt16LE(((i / 2) * (index + 3) * 37) % 8_000 - 4_000, i);
    yield chunk;
  }
}

test('mode 1 parks a muted quiet engine, keeps playback warm, and wakes for an unmute', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withEngine('1', async (real, errors) => {
    let frames = 0;
    real.onFrame(() => { frames += 1; });
    real.config({ ship_all: true, muted: false });
    await sleep(500);
    assert.ok(frames >= 3, 'awake capture ships frames');

    real.config({ muted: true });
    await sleep(2_600); // past the quiet period: capture is parked
    await real.play(1, oneSecondOfAudio(), 'pcm24k'); // wakes capture first, still confirmed
    await sleep(2_800); // quiet again: parked again
    const [first, second] = await nextCounters(real, 2, 14_000);
    assert.equal(second, first, 'a parked engine captures nothing between heartbeats');

    const before = frames;
    real.config({ muted: false });
    await sleep(1_000);
    assert.ok(frames - before >= 3, 'an unmute wakes capture and frames resume');
    assert.deepEqual(errors, []);
  });
});

test('mode 0 keeps capturing through the same sequence', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withEngine(undefined, async (real, errors) => {
    real.config({ ship_all: true, muted: true });
    await sleep(2_600);
    await real.play(1, oneSecondOfAudio(), 'pcm24k');
    await sleep(2_800);
    const [first, second] = await nextCounters(real, 2, 14_000);
    assert.ok(second - first >= 200, `a hot engine keeps counting frames (${first} -> ${second})`);
    assert.deepEqual(errors, []);
  });
});

test('an invalid value behaves exactly like mode 0', { timeout: TEST_TIMEOUT_MS }, async () => {
  await withEngine('banana', async (real, errors) => {
    real.config({ ship_all: true, muted: true });
    await sleep(2_600);
    const [first, second] = await nextCounters(real, 2, 14_000);
    assert.ok(second - first >= 200, `${first} -> ${second}`);
    assert.deepEqual(errors, []);
  });
});
