/** Replay the measured worker acknowledgement whose ~10ms starvation became ~608ms of native silence. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PcmPlayout } from '../src/voice/live/PcmPlayout.js';
import { LIVE_PLAYOUT_BUFFER_MS } from '../src/voice-input/liveBinding.js';

interface Arrivals {
  chunk_ms: number;
  late_packet_index: number;
  arrival_ms: number[];
}

function replay(fixture: Arrivals) {
  const reserve = new PcmPlayout(LIVE_PLAYOUT_BUFFER_MS);
  const packets = fixture.arrival_ms.map((_, index) => {
    const packet = Buffer.alloc(fixture.chunk_ms * 48, 1);
    packet.writeUInt32LE(index);
    return packet;
  });
  const delivered: Buffer[] = [];
  const at: number[] = [];
  const gaps: number[] = [];
  let deviceUntil: number | null = null;
  let timer: number | null = null;
  const play = (chunks: Buffer[], now: number): void => {
    if (chunks.length === 0) return;
    if (deviceUntil !== null && now > deviceUntil) gaps.push(now - deviceUntil);
    // Independent 24kHz device consumes each byte's duration, regardless of reserve policy.
    deviceUntil = Math.max(now, deviceUntil ?? now) + chunks.reduce((sum, chunk) => sum + chunk.length / 48, 0);
    delivered.push(...chunks);
    at.push(...chunks.map(() => now));
  };
  for (const [index, now] of fixture.arrival_ms.entries()) {
    if (timer !== null && timer <= now) play(reserve.release(), timer);
    play(reserve.push(packets[index]!, now), now);
    const wait = reserve.waitMs(now);
    timer = wait === null ? null : now + wait;
  }
  if (timer !== null) play(reserve.release(), timer);
  return { packets, delivered, at, gaps };
}

test('the measured late worker-acknowledgement packet resumes immediately without another startup reserve', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/live-worker-underflow.json', import.meta.url), 'utf8')) as Arrivals;
  const { packets, delivered, at, gaps } = replay(fixture);
  const late = fixture.late_packet_index;
  assert.equal(at[late], fixture.arrival_ms[late], 'already-starved playback must not hold available audio for another reserve');
  assert.ok(Math.max(...gaps) < 20, `only measured upstream starvation remains, got gaps ${gaps}`);
  assert.deepEqual(delivered, packets, 'every provider byte is delivered once, unchanged and ordered');
  assert.ok(at[0]! <= LIVE_PLAYOUT_BUFFER_MS, 'the initial jitter reserve remains bounded');
});

test('an empty release cannot bypass the startup reserve, and interruption reset restores it', () => {
  const reserve = new PcmPlayout(700);
  const packet = Buffer.alloc(4_800, 1);
  assert.deepEqual(reserve.release(), []);
  assert.deepEqual(reserve.push(packet, 0), []);
  assert.deepEqual(reserve.release(), [packet]);
  const resumed = reserve.push(packet, 10_000);
  assert.equal(resumed.length, 1, 'even a long upstream gap adds no second startup delay');
  assert.equal(resumed[0], packet, 'the original packet is forwarded unchanged');
  reserve.reset();
  assert.deepEqual(reserve.push(packet, 20_000), [], 'a genuine interruption starts a fresh reserve');
  assert.equal(reserve.waitMs(20_000), 700);
});
