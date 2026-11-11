/** The native apple/tree pause: replay measured arrivals through the production reserve. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PcmPlayout } from '../src/voice/live/PcmPlayout.js';
import { LIVE_PLAYOUT_BUFFER_MS } from '../src/voice-input/liveBinding.js';

test('the production reserve retains all measured reply packets without running the device dry', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/live-output-jitter.json', import.meta.url), 'utf8')) as {
    chunk_ms: number; arrival_ms: number[];
  };
  const packets = fixture.arrival_ms.map((_, index) => {
    const pcm = Buffer.alloc(fixture.chunk_ms * 48);
    pcm.writeInt32LE(index + 1);
    return pcm;
  });
  const reserve = new PcmPlayout(LIVE_PLAYOUT_BUFFER_MS);
  const delivered: Buffer[] = [];
  const gaps: number[] = [];
  let deviceUntil: number | null = null;
  let timer: number | null = null;
  let firstPlay: number | null = null;
  // Independent device: time consumes exactly24 mono samples per millisecond.
  const play = (chunks: Buffer[], now: number): void => {
    if (chunks.length === 0) return;
    firstPlay ??= now;
    if (deviceUntil !== null && now > deviceUntil) gaps.push(now - deviceUntil);
    deviceUntil = Math.max(now, deviceUntil ?? now) + chunks.reduce((sum, pcm) => sum + pcm.length / 48, 0);
    delivered.push(...chunks);
  };
  for (const [index, now] of fixture.arrival_ms.entries()) {
    if (timer !== null && timer <= now) play(reserve.release(), timer);
    play(reserve.push(packets[index]!, now), now);
    const wait = reserve.waitMs(now);
    timer = wait === null ? null : now + wait;
  }
  if (timer !== null) play(reserve.release(), timer);
  assert.deepEqual(gaps, [], 'measured delivery must not insert silence inside the reply');
  assert.deepEqual(delivered, packets, 'every PCM packet stays byte-identical and in order');
  assert.ok(firstPlay !== null && firstPlay <= LIVE_PLAYOUT_BUFFER_MS, 'initial wait stays bounded');
});
