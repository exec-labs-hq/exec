import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintHyperframeHtml } from '@hyperframes/lint';
import {
  buildAudioMixPlan,
  buildTimelinePlan,
  compile,
  dbToLinear,
  decimateVolumePoints,
  evaluateEnvelopeAtMs,
  getPreviewParityPoints,
  MAX_AUTOMATION_POINTS,
  type Timeline,
  type VolumePoint,
} from '../../src/index.js';
import { createTestOptions, HASH_AUD_A, HASH_VID_A, makeAudioClip, makeVideoClip } from './fixtures.js';

const HASH_VOICE_A = '7'.repeat(40);
const HASH_VOICE_B = '8'.repeat(40);
const linearToDbFloor = (v: number): number => 20 * Math.log10(Math.max(v, 1e-5));

test('mix build order: base gain * track gainDb, mute/muteSource -> 0, and linear fades', () => {
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_mu', kind: 'music', name: 'Music', order: 1, muted: false, locked: false, gainDb: -6 },
      { id: 'trk_sfx', kind: 'sfx', name: 'SFX', order: 2, muted: true, locked: false, gainDb: 3 },
    ],
    clips: [
      makeVideoClip({
        id: 'vid_muted_src', start: 0, dur: 60, muteSource: true,
        src: { hash: HASH_VID_A, ext: 'mp4', durationMs: 4000, w: 1920, h: 1080, hasAudio: true },
      }),
      makeAudioClip({ id: 'aud_faded', track: 'trk_mu', start: 0, dur: 120, gain: 0.8, fadeInF: 15, fadeOutF: 30 }),
      makeAudioClip({ id: 'aud_muted_trk', track: 'trk_sfx', start: 0, dur: 60, gain: 1.2, fadeInF: 10, fadeOutF: 10 }),
    ],
  };

  const { audio } = buildAudioMixPlan(buildTimelinePlan(timeline));
  assert.equal(audio.clips.some((c) => c.id === 'vid_muted_src'), false);

  const faded = audio.clips.find((c) => c.id === 'aud_faded')!;
  const expectedPeak = Math.round(0.8 * dbToLinear(-6) * 1_000_000) / 1_000_000;
  assert.equal(evaluateEnvelopeAtMs(faded.envelope, 0), 0);
  assert.ok(Math.abs(evaluateEnvelopeAtMs(faded.envelope, 250) - expectedPeak / 2) < 1e-4);
  assert.equal(evaluateEnvelopeAtMs(faded.envelope, 500), expectedPeak);
  assert.equal(evaluateEnvelopeAtMs(faded.envelope, 3000), expectedPeak);
  assert.ok(Math.abs(evaluateEnvelopeAtMs(faded.envelope, 3500) - expectedPeak / 2) < 1e-4);
  assert.equal(evaluateEnvelopeAtMs(faded.envelope, 4000), 0);

  const muted = audio.clips.find((c) => c.id === 'aud_muted_trk')!;
  assert.deepEqual(muted.envelope, [{ tMs: 0, v: 0 }, { tMs: 2000, v: 0 }]);
});

test('ducking requires explicit track duck: true or options.ducking opt-in, and applies 150ms attack and 400ms release', () => {
  const baseTracks = [
    { id: 'trk_mu', kind: 'music' as const, name: 'Music', order: 0, muted: false, locked: false, gainDb: 0 },
    { id: 'trk_vo', kind: 'voice' as const, name: 'Voice', order: 1, muted: false, locked: false, gainDb: 0 },
  ];
  const clips = [
    makeAudioClip({ id: 'mu_1', track: 'trk_mu', start: 0, dur: 180, gain: 1, fadeInF: 0, fadeOutF: 0 }),
    makeAudioClip({
      id: 'vo_1', track: 'trk_vo', start: 60, dur: 45, gain: 1, fadeInF: 0, fadeOutF: 0,
      src: { hash: HASH_VOICE_A, ext: 'mp3', durationMs: 2000, hasAudio: true },
    }),
  ];

  // Tracks without duck: true do NOT duck unless options.ducking explicitly opts in
  const defaultPlan = buildTimelinePlan({ settings: { width: 1920, height: 1080, fps: 30 }, tracks: baseTracks, clips });
  const unopted = compile(defaultPlan, createTestOptions());
  assert.deepEqual(unopted.audio.clips.find((c) => c.id === 'mu_1')!.envelope, [{ tMs: 0, v: 1 }, { tMs: 6000, v: 1 }]);
  const optInViaOption = compile(defaultPlan, createTestOptions({ ducking: true }));
  const duckedGain = Math.round(dbToLinear(-12) * 1_000_000) / 1_000_000;
  assert.equal(evaluateEnvelopeAtMs(optInViaOption.audio.clips.find((c) => c.id === 'mu_1')!.envelope, 2750), duckedGain);

  const voiceDuckPlan = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [baseTracks[0]!, { ...baseTracks[1]!, duck: true }],
    clips,
  });
  assert.equal(evaluateEnvelopeAtMs(compile(voiceDuckPlan, createTestOptions()).audio.clips.find((c) => c.id === 'mu_1')!.envelope, 2750), duckedGain);

  const plan = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ ...baseTracks[0]!, duck: true }, baseTracks[1]!],
    clips,
  });
  const res = compile(plan, createTestOptions());
  const mu = res.audio.clips.find((c) => c.id === 'mu_1')!;

  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 1000), 1);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 1850), 1);
  assert.ok(evaluateEnvelopeAtMs(mu.envelope, 1925) < 0.7 && evaluateEnvelopeAtMs(mu.envelope, 1925) > 0.5);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 2000), duckedGain);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 2750), duckedGain);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 3500), duckedGain);
  assert.ok(evaluateEnvelopeAtMs(mu.envelope, 3700) > duckedGain && evaluateEnvelopeAtMs(mu.envelope, 3700) < 1);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 3900), 1);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 5500), 1);

  const unducked = compile(plan, createTestOptions({ ducking: false }));
  assert.deepEqual(unducked.audio.clips.find((c) => c.id === 'mu_1')!.envelope, [
    { tMs: 0, v: 1 },
    { tMs: 6000, v: 1 },
  ]);
});

test('overlapping and close (<600ms) voice clips merge without double-ducking while >=600ms gaps recover', () => {
  const voiceSrcA = { hash: HASH_VOICE_A, ext: 'mp3', durationMs: 3000, hasAudio: true };
  const voiceSrcB = { hash: HASH_VOICE_B, ext: 'mp3', durationMs: 3000, hasAudio: true };
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_mu', kind: 'music', name: 'Music', order: 0, muted: false, locked: false, gainDb: 0, duck: true },
      { id: 'trk_vo1', kind: 'voice', name: 'Voice A', order: 1, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_vo2', kind: 'voice', name: 'Voice B', order: 2, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeAudioClip({ id: 'mu_1', track: 'trk_mu', start: 0, dur: 240, gain: 1, fadeInF: 0, fadeOutF: 0 }),
      makeAudioClip({ id: 'vo_a', track: 'trk_vo1', start: 30, dur: 45, gain: 1, fadeInF: 0, fadeOutF: 0, src: voiceSrcA }),
      makeAudioClip({ id: 'vo_b', track: 'trk_vo2', start: 60, dur: 45, gain: 1, fadeInF: 0, fadeOutF: 0, src: voiceSrcB }),
      makeAudioClip({ id: 'vo_c', track: 'trk_vo1', start: 117, dur: 27, gain: 1, fadeInF: 0, fadeOutF: 0, src: voiceSrcA }),
      makeAudioClip({ id: 'vo_d', track: 'trk_vo1', start: 171, dur: 15, gain: 1, fadeInF: 0, fadeOutF: 0, src: voiceSrcA }),
    ],
  };

  const res = compile(buildTimelinePlan(timeline), createTestOptions());
  const mu = res.audio.clips.find((c) => c.id === 'mu_1')!;
  const singleDuck = Math.round(dbToLinear(-12) * 1_000_000) / 1_000_000;

  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 2250), singleDuck);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 3700), singleDuck);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 5350), 1);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 5900), singleDuck);
});

test('peaks-v1 20ms speech activity bytes refine voice ducking spans across >400ms silences', () => {
  const peaks = new Uint8Array(200);
  peaks.fill(120, 30, 60);  // 600..1200ms speech
  peaks.fill(110, 72, 100); // 1440..2000ms speech (240ms pause bridged)
  peaks.fill(100, 145, 170); // 2900..3400ms speech (900ms silence split)

  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_mu', kind: 'music', name: 'Music', order: 0, muted: false, locked: false, gainDb: 0, duck: true },
      { id: 'trk_vo', kind: 'voice', name: 'Voice', order: 1, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeAudioClip({ id: 'mu_1', track: 'trk_mu', start: 0, dur: 150, gain: 1, fadeInF: 0, fadeOutF: 0 }),
      makeAudioClip({
        id: 'vo_peaks', track: 'trk_vo', start: 0, dur: 120, gain: 1, fadeInF: 0, fadeOutF: 0,
        src: { hash: HASH_VOICE_A, ext: 'mp3', durationMs: 4000, hasAudio: true },
      }),
    ],
  };

  const res = compile(
    buildTimelinePlan(timeline),
    createTestOptions({ peaksByHash: { [HASH_VOICE_A]: peaks } }),
  );
  const mu = res.audio.clips.find((c) => c.id === 'mu_1')!;
  const ducked = Math.round(dbToLinear(-12) * 1_000_000) / 1_000_000;

  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 200), 1);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 900), ducked);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 1320), ducked);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 2550), 1);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 3100), ducked);
  assert.equal(evaluateEnvelopeAtMs(mu.envelope, 4000), 1);
});

test('decimation tolerance <=0.05dB, <=512 cap, data-automation 1:1 parity, and SL15 parity hook', async () => {
  const collinear: VolumePoint[] = Array.from({ length: 51 }, (_, i) => ({
    tMs: i * 20,
    v: Number((0.2 + (0.8 * i) / 50).toFixed(6)),
  }));
  const decimated = decimateVolumePoints(collinear, 0.05, MAX_AUTOMATION_POINTS);
  assert.equal(decimated.length < collinear.length, true);
  for (const pt of collinear) {
    const interp = evaluateEnvelopeAtMs(decimated, pt.tMs);
    assert.ok(Math.abs(linearToDbFloor(interp) - linearToDbFloor(pt.v)) <= 0.05);
  }

  const manyBins = new Uint8Array(36_000);
  for (let dip = 0; dip < 300; dip++) {
    const startBin = dip * 110 + 10;
    manyBins.fill(150, startBin, startBin + 40);
  }
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_mu', kind: 'music', name: 'Music', order: 0, muted: false, locked: false, gainDb: 0, duck: true },
      { id: 'trk_vo', kind: 'voice', name: 'Voice', order: 1, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeAudioClip({
        id: 'mu_dense', track: 'trk_mu', start: 0, dur: 21_600, gain: 1, fadeInF: 30, fadeOutF: 30,
        src: { hash: HASH_AUD_A, ext: 'mp3', durationMs: 720_000, hasAudio: true },
      }),
      makeAudioClip({
        id: 'vo_dense', track: 'trk_vo', start: 0, dur: 21_600, gain: 1, fadeInF: 0, fadeOutF: 0,
        src: { hash: HASH_VOICE_A, ext: 'mp3', durationMs: 720_000, hasAudio: true },
      }),
    ],
  };

  const res = compile(
    buildTimelinePlan(timeline),
    createTestOptions({ peaksByHash: { [HASH_VOICE_A]: manyBins } }),
  );
  const mixClip = res.audio.clips.find((c) => c.id === 'mu_dense')!;
  assert.ok(mixClip.envelope.length <= MAX_AUTOMATION_POINTS && mixClip.envelope.length > 20);

  const autoMatch = /id="c_mu_dense"[^>]*data-volume="1"[^>]*data-automation='([^']+)'/u.exec(res.html);
  assert.notEqual(autoMatch, null);
  const parsed = JSON.parse(autoMatch![1]!) as { lanes: Array<{ points: Array<{ t: number; v: number }> }> };
  const pts = parsed.lanes[0]!.points;
  assert.equal(pts.length, mixClip.envelope.length);
  for (let i = 0; i < pts.length; i++) {
    assert.equal(pts[i]!.t, Math.round((mixClip.envelope[i]!.tMs / 1000) * 1_000_000) / 1_000_000);
    assert.equal(pts[i]!.v, mixClip.envelope[i]!.v);
  }

  const parity = getPreviewParityPoints(res.audio, 10);
  assert.equal(parity.mu_dense?.length, 10);
  for (const sample of parity.mu_dense!) {
    assert.equal(sample.v, evaluateEnvelopeAtMs(mixClip.envelope, sample.tMs));
  }

  const lint = await lintHyperframeHtml(res.html, { host: 'studio' });
  assert.equal(lint.errorCount, 0);
  assert.equal(lint.warningCount, 0);
});
