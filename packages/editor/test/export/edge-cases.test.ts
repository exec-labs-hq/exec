import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildTimelinePlan,
  ExportPlanError,
  planExport,
  resolveExportDimensions,
  type AudioMixPlan,
  type StillMotion,
  type TransitionKind,
} from '../../src/index.js';
import {
  HASH_AUD_A,
  HASH_IMG_A,
  HASH_MOT_A,
  HASH_VID_A,
  HASH_VID_B,
  makeAud,
  makeImg,
  makeMot,
  makeVid,
  vTrack,
} from './fixtures.js';

test('all 6 transition kinds and all 4 active stillMotion kinds map cleanly', () => {
  const transitions: readonly TransitionKind[] = [
    'dissolve',
    'fade-black',
    'wipe-left',
    'wipe-right',
    'slide-left',
    'slide-right',
  ];
  for (const kind of transitions) {
    const plan = buildTimelinePlan({
      settings: { width: 1920, height: 1080, fps: 30 },
      tracks: [vTrack()],
      clips: [
        makeVid({ id: 'c1', start: 0, dur: 60, inMs: 0 }),
        makeVid({
          id: 'c2',
          start: 50,
          dur: 60,
          inMs: 0,
          src: { hash: HASH_VID_B, ext: 'mp4', hasAudio: false },
          transition: { kind, frames: 10 },
        }),
      ],
    });
    const out = planExport(plan);
    assert.deepEqual(out.spec.visual[1]?.transitionIn, { kind, frames: 10 });
  }

  const motions: readonly Exclude<StillMotion, 'none'>[] = [
    'zoom-in',
    'zoom-out',
    'pan-left',
    'pan-right',
  ];
  for (const stillMotion of motions) {
    const plan = buildTimelinePlan({
      settings: { width: 1920, height: 1080, fps: 30 },
      tracks: [vTrack()],
      clips: [makeImg({ id: 'i1', start: 0, dur: 60, stillMotion })],
    });
    const out = planExport(plan);
    assert.equal(out.spec.visual[0]?.stillMotion, stillMotion);
  }
});

test('pending clips (src: null) render as black gaps and drop dangling transitionIn', () => {
  const plan = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [vTrack()],
    clips: [
      makeVid({ id: 'pending_1', start: 0, dur: 60, src: null, pending: 'gen_123' }),
      makeVid({
        id: 'vid_after',
        start: 48,
        dur: 60,
        inMs: 0,
        transition: { kind: 'dissolve', frames: 12 },
      }),
    ],
  });
  const out = planExport(plan);
  assert.equal(out.spec.durationF, 108);
  assert.equal(out.spec.visual.length, 1);
  assert.equal(out.spec.visual[0]?.id, 'vid_after');
  assert.equal(out.spec.visual[0]?.transitionIn, undefined);
});

test('custom audioMix ducking points pass through and muteSource excludes video audio', () => {
  const plan = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      vTrack('trk_v1', 0),
      { id: 'trk_a1', kind: 'music', name: 'Music', order: 1, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeVid({
        id: 'vid_muted_src',
        start: 0,
        dur: 90,
        muteSource: true,
        src: { hash: HASH_VID_A, ext: 'mp4', hasAudio: true },
      }),
      makeAud({ id: 'aud_ducked', start: 0, dur: 90 }),
    ],
  });

  const duckedMix: AudioMixPlan = {
    sampleRate: 48000,
    clips: [
      {
        id: 'aud_ducked',
        hash: HASH_AUD_A,
        ext: 'mp3',
        startMs: 0,
        inMs: 250,
        durMs: 3000,
        speed: 1,
        envelope: [
          { tMs: 0, v: 0.8 },
          { tMs: 850, v: 0.8 },
          { tMs: 1000, v: 0.2 },
          { tMs: 2000, v: 0.2 },
          { tMs: 2400, v: 0.8 },
          { tMs: 3000, v: 0.8 },
        ],
      },
    ],
  };

  const out = planExport(plan, { audioMix: duckedMix });
  assert.equal(out.spec.audio.length, 1);
  assert.equal(out.spec.audio[0]?.id, 'aud_ducked');
  assert.equal(out.spec.audio[0]?.inMs, 250);
  assert.deepEqual(out.spec.audio[0]?.points, duckedMix.clips[0]!.envelope);
});

test('empty timeline, source collection, size presets, and model validation errors', () => {
  const emptyPlan = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [vTrack()],
    clips: [],
  });
  const emptyOut = planExport(emptyPlan);
  assert.equal(emptyOut.spec.durationF, 0);
  assert.deepEqual(emptyOut.estimate, {
    estSeconds: 0,
    estPeakMb: 220,
    motionSeconds: 0,
    bytes: 0,
  });

  assert.deepEqual(resolveExportDimensions(1080, 1920, '4k', 'standard'), { width: 2160, height: 3840 });
  assert.deepEqual(resolveExportDimensions(1920, 1080, '4k', 'standard'), { width: 3840, height: 2160 });

  const withMotionAssets = buildTimelinePlan(
    {
      settings: { width: 1920, height: 1080, fps: 30 },
      tracks: [{ id: 'trk_m1', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 }],
      clips: [
        makeMot({
          id: 'mot_assets',
          start: 0,
          dur: 60,
          assets: { logo: { hash: HASH_IMG_A, ext: 'png' } },
        }),
      ],
    },
    {
      brand: { colors: {}, fonts: [{ family: 'Brand', hash: '6'.repeat(40), ext: 'ttf' }] },
    },
  );
  const assetOut = planExport(withMotionAssets);
  assert.equal(Boolean(assetOut.sources[HASH_MOT_A]), true);
  assert.equal(Boolean(assetOut.sources[HASH_IMG_A]), true);
  assert.equal(Boolean(assetOut.sources['6'.repeat(40)]), true);
  assert.deepEqual(assetOut.media.map(({ ext }) => ext).sort(), ['png', 'ttf']);

  const tooManyVisualLayers = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      vTrack('v0', 0, 'video'),
      vTrack('v1', 1, 'overlay'),
      vTrack('v2', 2, 'overlay'),
      vTrack('v3', 3, 'overlay'),
      vTrack('v4', 4, 'overlay'),
    ],
    clips: [],
  });
  assert.throws(
    () => planExport(tooManyVisualLayers),
    (err: unknown) => err instanceof ExportPlanError && err.code === 'layers',
  );
});
