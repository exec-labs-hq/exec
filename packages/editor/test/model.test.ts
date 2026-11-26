import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  buildTimelinePlan,
  clampToFrame,
  createTimelineId,
  framesToMs,
  framesToSec,
  isValidTimelineId,
  msToFrames,
  sha256Hex,
  validate,
  type Clip,
  type MediaClip,
  type MotionClip,
  type Timeline,
  type Track,
} from '../src/model/index.js';

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);
const HASH_C = 'c'.repeat(40);

function baseTimeline(overrides: Partial<Timeline> = {}): Timeline {
  return {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_m1', kind: 'motion', name: 'Motion 1', order: 1, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_a1', kind: 'music', name: 'Music 1', order: 2, muted: false, locked: false, gainDb: -6 },
      { id: 'trk_c1', kind: 'caption', name: 'Captions', order: 3, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [],
    ...overrides,
  };
}

function mediaClip(overrides: Partial<MediaClip> = {}): MediaClip {
  return {
    id: 'clp_1',
    track: 'trk_v1',
    type: 'media',
    mediaKind: 'video',
    start: 0,
    dur: 90,
    src: { hash: HASH_A, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false },
    inMs: 0,
    speed: 1,
    gain: 1,
    fadeInF: 0,
    fadeOutF: 0,
    fit: 'cover',
    muteSource: false,
    ...overrides,
  };
}

function motionClip(overrides: Partial<MotionClip> = {}): MotionClip {
  return {
    id: 'mot_1',
    track: 'trk_m1',
    type: 'motion',
    start: 0,
    dur: 60,
    blockId: 'title-kinetic',
    source: { hash: HASH_B, ext: 'html', bytes: 1024 },
    revision: 1,
    params: { title: 'Launch' },
    paramDefs: [{ key: 'title', type: 'text', label: 'Title', default: 'Hello' }],
    assets: {},
    scope: 'overlay',
    ...overrides,
  };
}

test('time helpers convert frames, ms, and exact 6-decimal seconds', () => {
  assert.equal(msToFrames(0, 30), 0);
  assert.equal(msToFrames(1000, 30), 30);
  assert.equal(msToFrames(500, 24), 12);
  assert.equal(msToFrames(33, 30), 1);

  assert.equal(framesToMs(30, 30), 1000);
  assert.equal(framesToMs(1, 30), 33);
  assert.equal(framesToMs(25, 25), 1000);
  assert.equal(framesToMs(1, 60), 17);

  assert.equal(framesToSec(0, 30), 0);
  assert.equal(framesToSec(30, 30), 1);
  assert.equal(framesToSec(1, 30), 0.033333);
  assert.equal(framesToSec(1, 24), 0.041667);
  assert.equal(framesToSec(15, 60), 0.25);

  assert.equal(clampToFrame(-4.8), 0);
  assert.equal(clampToFrame(12.6), 13);
  assert.equal(clampToFrame(42.2, 0, 30), 30);
  assert.equal(clampToFrame(2, 5, 20), 5);
});

test('timeline id helpers validate format and generate 12-char ids', () => {
  assert.equal(isValidTimelineId('clip_01-A'), true);
  assert.equal(isValidTimelineId(''), false);
  assert.equal(isValidTimelineId('bad space'), false);
  assert.equal(isValidTimelineId('x'.repeat(65)), false);
  const generated = createTimelineId();
  assert.equal(generated.length, 12);
  assert.equal(isValidTimelineId(generated), true);
});

test('pure-TS sha256Hex matches node:crypto across empty, multi-block, and UTF-8 inputs', () => {
  for (const sample of ['', 'abc', 'a'.repeat(200), 'Exec video timeline 🚀 café 日本語']) {
    const expected = createHash('sha256').update(sample, 'utf8').digest('hex');
    assert.equal(sha256Hex(sample), expected);
  }
});

test('validate accepts clean timeline and enforces id, limits, and layers invariants', () => {
  const clean = baseTimeline({ clips: [mediaClip(), motionClip()] });
  assert.deepEqual(validate(clean), []);

  // id: invalid characters and cross-entity collision
  const badId = baseTimeline({ clips: [mediaClip({ id: 'bad id!' })] });
  assert.equal(validate(badId).some((v) => v.code === 'id'), true);
  const dupWithTrack = baseTimeline({ clips: [mediaClip({ id: 'trk_v1' })] });
  assert.equal(validate(dupWithTrack).some((v) => v.code === 'id'), true);

  // limits: >32 tracks, >60 motion clips, >64 audio-bearing clips, >1800s length
  const tooManyTracks: Track[] = Array.from({ length: 33 }, (_, i) => ({
    id: `t_${i}`,
    kind: 'caption',
    name: `T${i}`,
    order: i,
    muted: false,
    locked: false,
    gainDb: 0,
  }));
  assert.equal(validate(baseTimeline({ tracks: tooManyTracks })).some((v) => v.code === 'limits'), true);

  const tooManyMotion: Clip[] = Array.from({ length: 61 }, (_, i) =>
    motionClip({ id: `m_${i}`, start: i * 10, dur: 5 }),
  );
  assert.equal(validate(baseTimeline({ clips: tooManyMotion })).some((v) => v.code === 'limits'), true);

  const tooManyAudio: Clip[] = Array.from({ length: 65 }, (_, i) =>
    mediaClip({
      id: `a_${i}`,
      track: 'trk_a1',
      mediaKind: 'audio',
      start: i * 10,
      dur: 5,
      src: { hash: HASH_C, ext: 'mp3', hasAudio: true },
    }),
  );
  assert.equal(validate(baseTimeline({ clips: tooManyAudio })).some((v) => v.code === 'limits'), true);

  const tooLong = baseTimeline({ clips: [mediaClip({ start: 54_000, dur: 1 })] });
  assert.equal(validate(tooLong).some((v) => v.code === 'limits'), true);

  // layers: >4 video or overlay tracks
  const fiveLayers: Track[] = Array.from({ length: 5 }, (_, i) => ({
    id: `v_${i}`,
    kind: i % 2 === 0 ? 'video' : 'overlay',
    name: `V${i}`,
    order: i,
    muted: false,
    locked: false,
    gainDb: 0,
  }));
  assert.equal(validate(baseTimeline({ tracks: fiveLayers })).some((v) => v.code === 'layers'), true);
});

test('validate enforces range, kind, overlap (transitions and audio fades), src, and motion', () => {
  // range
  assert.equal(
    validate(baseTimeline({ settings: { width: 1921, height: 1080, fps: 30 } })).some((v) => v.code === 'range'),
    true,
  );
  assert.equal(validate(baseTimeline({ clips: [mediaClip({ dur: 0 })] })).some((v) => v.code === 'range'), true);
  assert.equal(validate(baseTimeline({ clips: [mediaClip({ speed: 8 })] })).some((v) => v.code === 'range'), true);
  assert.equal(validate(baseTimeline({ clips: [mediaClip({ gain: 5 })] })).some((v) => v.code === 'range'), true);
  assert.equal(
    validate(baseTimeline({ clips: [mediaClip({ dur: 20, fadeInF: 11 })] })).some((v) => v.code === 'range'),
    true,
  );

  // kind
  assert.equal(
    validate(baseTimeline({ clips: [mediaClip({ track: 'trk_a1', mediaKind: 'video' })] })).some(
      (v) => v.code === 'kind',
    ),
    true,
  );
  assert.equal(
    validate(baseTimeline({ clips: [motionClip({ track: 'trk_v1' })] })).some((v) => v.code === 'kind'),
    true,
  );

  // overlap: plain video overlap fails; exact transition overlap succeeds; wrong transition overlap fails
  const plainOverlap = baseTimeline({
    clips: [mediaClip({ id: 'c1', start: 0, dur: 60 }), mediaClip({ id: 'c2', start: 50, dur: 60 })],
  });
  assert.equal(validate(plainOverlap).some((v) => v.code === 'overlap'), true);

  const validTransition = baseTimeline({
    clips: [
      mediaClip({ id: 'c1', start: 0, dur: 60 }),
      mediaClip({ id: 'c2', start: 48, dur: 60, transition: { kind: 'dissolve', frames: 12 } }),
    ],
  });
  assert.deepEqual(validate(validTransition), []);

  const badTransition = baseTimeline({
    clips: [
      mediaClip({ id: 'c1', start: 0, dur: 60 }),
      mediaClip({ id: 'c2', start: 50, dur: 60, transition: { kind: 'dissolve', frames: 12 } }),
    ],
  });
  assert.equal(validate(badTransition).some((v) => v.code === 'overlap'), true);

  // audio crossfade overlap <= min(prev.fadeOutF, curr.fadeInF)
  const validAudioFade = baseTimeline({
    clips: [
      mediaClip({ id: 'a1', track: 'trk_a1', mediaKind: 'audio', start: 0, dur: 60, fadeOutF: 15 }),
      mediaClip({ id: 'a2', track: 'trk_a1', mediaKind: 'audio', start: 50, dur: 60, fadeInF: 12 }),
    ],
  });
  assert.deepEqual(validate(validAudioFade), []);

  const excessiveAudioOverlap = baseTimeline({
    clips: [
      mediaClip({ id: 'a1', track: 'trk_a1', mediaKind: 'audio', start: 0, dur: 60, fadeOutF: 8 }),
      mediaClip({ id: 'a2', track: 'trk_a1', mediaKind: 'audio', start: 50, dur: 60, fadeInF: 12 }),
    ],
  });
  assert.equal(validate(excessiveAudioOverlap).some((v) => v.code === 'overlap'), true);

  // src: missing both src and pending fails; pending succeeds
  assert.equal(validate(baseTimeline({ clips: [mediaClip({ src: null })] })).some((v) => v.code === 'src'), true);
  assert.equal(validate(baseTimeline({ clips: [mediaClip({ src: { hash: HASH_A, ext: 'MP4' } })] })).some((v) => v.code === 'src'), true);
  assert.equal(validate(baseTimeline({ clips: [mediaClip({ src: { hash: HASH_A, ext: 'mp4/x' } })] })).some((v) => v.code === 'src'), true);
  assert.equal(validate(baseTimeline({ clips: [mediaClip({ fit: 'fill' as 'cover' })] })).some((v) => v.code === 'range'), true);
  assert.equal(validate(baseTimeline({ clips: [mediaClip({ mediaKind: 'image', stillMotion: 'spin' as 'none' })] })).some((v) => v.code === 'range'), true);
  assert.equal(validate(baseTimeline({ clips: [mediaClip({ id: 'c1', start: 0, dur: 60 }), mediaClip({ id: 'c2', start: 48, dur: 60, transition: { kind: 'flip' as 'dissolve', frames: 12 } })] })).some((v) => v.code === 'range'), true);
  assert.equal(validate(baseTimeline({ clips: [{ id: 'cap_bad', track: 'trk_c1', type: 'caption', start: 0, dur: 30, words: [], style: 'neon' as 'pop', position: 'bottom', scale: 1, colorToken: 'primary' }] })).some((v) => v.code === 'range'), true);
  assert.deepEqual(validate(baseTimeline({ clips: [mediaClip({ src: null, pending: 'gen_1' })] })), []);
  // motion: >128 KiB single source, >4 MiB total, undeclared param
  assert.equal(
    validate(
      baseTimeline({ clips: [motionClip({ source: { hash: HASH_B, ext: 'html', bytes: 132_000 } })] }),
    ).some((v) => v.code === 'motion'),
    true,
  );
  const overTotalMotion: Clip[] = Array.from({ length: 35 }, (_, i) =>
    motionClip({
      id: `mc_${i}`,
      start: i * 10,
      dur: 5,
      source: { hash: i.toString(16).padStart(40, 'b'), ext: 'html', bytes: 125_000 },
    }),
  );
  assert.equal(validate(baseTimeline({ clips: overTotalMotion })).some((v) => v.code === 'motion'), true);
  assert.equal(
    validate(baseTimeline({ clips: [motionClip({ params: { title: 'Ok', extra: 1 } })] })).some(
      (v) => v.code === 'motion',
    ),
    true,
  );
});

test('buildTimelinePlan sorts clips by track order then start and produces deterministic planHash', () => {
  const cLate = mediaClip({ id: 'c_late', track: 'trk_v1', start: 90, dur: 30 });
  const cEarly = mediaClip({ id: 'c_early', track: 'trk_v1', start: 0, dur: 30 });
  const mClip = motionClip({ id: 'm_top', track: 'trk_m1', start: 0, dur: 30 });

  const planA = buildTimelinePlan(baseTimeline({ clips: [mClip, cLate, cEarly] }), {
    brand: { colors: { z: '#111111', a: '#ffffff' }, fonts: [] },
    media: { [HASH_A]: { ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false, proxyReady: true } },
  });
  const planB = buildTimelinePlan(baseTimeline({ clips: [cEarly, cLate, mClip] }), {
    brand: { colors: { a: '#ffffff', z: '#111111' }, fonts: [] },
    media: { [HASH_A]: { proxyReady: true, hasAudio: false, h: 1080, w: 1920, durationMs: 5000, ext: 'mp4' } },
  });

  assert.deepEqual(
    planA.clips.map((c) => c.id),
    ['c_early', 'c_late', 'm_top'],
  );
  assert.equal(planA.planHash, planB.planHash);
  assert.match(planA.planHash, /^[0-9a-f]{64}$/u);
});
