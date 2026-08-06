/**
 * audioClaim (feature 2026-07-27-realtime-voice-host, T6.B).
 *
 * The single-claim invariant and its epoch guard are the most safety-relevant
 * part of the audio path. These prove: one holder at a time, preemption is
 * discarding and observable, stale-epoch frames are dropped, and release is
 * idempotent.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioClaimArbiter,
  type ClaimChange,
  type ClaimLostReason,
  type VoiceClaimant,
  type VoiceSurface,
} from '../src/voice/audioClaim.js';

function claimant(surface: VoiceSurface, id: string) {
  const frames: number[] = [];
  const lost: ClaimLostReason[] = [];
  const c: VoiceClaimant = {
    surface,
    id,
    onAudioFrame: (_pcm, epoch) => frames.push(epoch),
    onClaimLost: (reason) => lost.push(reason),
  };
  return { c, frames, lost };
}

test('exactly one claimant holds the device and preemption is discarding', () => {
  const arbiter = new AudioClaimArbiter();
  const a = claimant('thread', 'tab-7');
  const b = claimant('ambient', 'overlay');

  arbiter.acquire(a.c);
  assert.equal(arbiter.holder?.id, 'tab-7');

  arbiter.acquire(b.c);
  assert.equal(arbiter.holder?.id, 'overlay', 'the new claimant holds the device');
  assert.deepEqual(a.lost, ['preempted'], 'the previous holder was told, once');
});

test('audio from a stale epoch is dropped, not delivered to the new holder', () => {
  const arbiter = new AudioClaimArbiter();
  const a = claimant('thread', 'tab-7');
  const b = claimant('ambient', 'overlay');

  const epochA = arbiter.acquire(a.c);
  const epochB = arbiter.acquire(b.c);

  // A frame captured for A arrives after B took the mic: must be dropped.
  assert.equal(arbiter.deliver(Buffer.from([1]), epochA), false);
  assert.equal(arbiter.deliver(Buffer.from([2]), epochB), true);
  assert.deepEqual(a.frames, [], 'no cross-surface audio leak');
  assert.deepEqual(b.frames, [epochB]);
});

test('release is idempotent and notifies once', () => {
  const arbiter = new AudioClaimArbiter();
  const a = claimant('thread', 'tab-7');
  arbiter.acquire(a.c);

  arbiter.release();
  arbiter.release(); // no-op
  assert.deepEqual(a.lost, ['released']);
  assert.equal(arbiter.holder, null);
  assert.equal(arbiter.currentEpoch, null);
});

test('claim changes are observable so preemption is never silent', () => {
  const changes: ClaimChange[] = [];
  const arbiter = new AudioClaimArbiter(() => 0, (c) => changes.push(c));
  const a = claimant('thread', 'tab-7');
  const b = claimant('ambient', 'overlay');

  arbiter.acquire(a.c);
  arbiter.acquire(b.c);
  arbiter.release();

  assert.deepEqual(
    changes.map((c) => `${c.id}:${c.reason}`),
    ['tab-7:acquired', 'tab-7:preempted', 'overlay:acquired', 'overlay:released'],
  );
});

test('an ambient claimant holds the device with only the two-method interface', () => {
  // Proves the generalisation: a non-thread surface needs no special support.
  const arbiter = new AudioClaimArbiter();
  const ambient = claimant('ambient', 'hotkey');
  const epoch = arbiter.acquire(ambient.c);
  assert.ok(arbiter.deliver(Buffer.from([9]), epoch));
  assert.equal(arbiter.holder?.surface, 'ambient');
});
