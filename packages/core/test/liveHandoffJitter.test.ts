/** Measured-arrival reserve policy replay; native pacing is verified separately. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { LIVE_PLAYOUT_BUFFER_MS } from '../src/voice-input/liveBinding.js';
import { PcmPlayout } from '../src/voice/live/PcmPlayout.js';

interface Arrivals {
  chunk_ms: number;
  first_voiced_index: number;
  last_voiced_index: number;
  arrival_ms: number[];
}

const fixture = JSON.parse(readFileSync(new URL('./fixtures/live-handoff-jitter.json', import.meta.url), 'utf8')) as Arrivals;

function replay(bufferMs: number) {
  const reserve = new PcmPlayout(bufferMs);
  const packets = fixture.arrival_ms.map((_, index) => {
    const packet = Buffer.alloc(fixture.chunk_ms * 48, index % 251);
    packet.writeUInt32LE(index);
    return packet;
  });
  const delivered: Buffer[] = [];
  const starts: number[] = [];
  let until: number | null = null;
  let timer: number | null = null;
  const play = (chunks: Buffer[], at: number): void => {
    for (const packet of chunks) {
      const start = Math.max(at, until ?? at);
      starts.push(start);
      until = start + packet.length / 48;
      delivered.push(packet);
    }
  };
  for (const [index, at] of fixture.arrival_ms.entries()) {
    if (timer !== null && timer <= at) play(reserve.release(), timer);
    play(reserve.push(packets[index]!, at), at);
    const wait = reserve.waitMs(at);
    timer = wait === null ? null : at + wait;
  }
  if (timer !== null) play(reserve.release(), timer);
  const gaps = starts.slice(1).map((at, index) => ({ index: index + 1, ms: at - starts[index]! - fixture.chunk_ms }))
    .filter(gap => gap.index > fixture.first_voiced_index && gap.index <= fixture.last_voiced_index && gap.ms > 0.01);
  return { packets, delivered, gaps };
}

test('the measured handoff reproduces starvation with the previous 700ms budget', () => {
  const { gaps } = replay(700);
  assert.equal(gaps.length, 1);
  assert.ok(Math.abs(gaps[0]!.ms - 102.970792) < 0.01, JSON.stringify(gaps));
});

test('the production reserve preserves source spacing throughout the measured handoff', () => {
  const { packets, delivered, gaps } = replay(LIVE_PLAYOUT_BUFFER_MS);
  assert.deepEqual(gaps, [], 'no extra silence between the first and last voiced packets');
  assert.deepEqual(delivered, packets, 'every source packet remains byte-identical and ordered');
});
