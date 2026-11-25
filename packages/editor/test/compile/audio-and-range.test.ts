import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintHyperframeHtml } from '@hyperframes/lint';
import {
  buildTimelinePlan,
  capVolumePoints,
  compile,
  MAX_AUTOMATION_POINTS,
  toVolumeAutomationPayload,
  type Timeline,
} from '../../src/index.js';
import {
  createTestOptions,
  HASH_AUD_A,
  HASH_VID_A,
  makeAudioClip,
  makeCaptionClip,
  makeMotionClip,
  makeVideoClip,
} from './fixtures.js';

test('range in player mode shifts intersecting media inMs, clamps duration, and skips pending clips with warning', async () => {
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_m1', kind: 'motion', name: 'M1', order: 1, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_a1', kind: 'music', name: 'A1', order: 2, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeVideoClip({ id: 'vid_straddle', start: 15, dur: 60, inMs: 200, speed: 2 }),
      makeVideoClip({ id: 'vid_pending', start: 75, dur: 30, src: null, pending: 'gen_pending' }),
      makeMotionClip({ id: 'mot_inlined', start: 30, dur: 30 }),
      makeAudioClip({ id: 'aud_straddle', start: 15, dur: 90, inMs: 100, gain: 0.5, fadeInF: 0, fadeOutF: 0 }),
    ],
  };
  const plan = buildTimelinePlan(timeline, {
    media: {
      [HASH_VID_A]: { ext: 'mp4', durationMs: 8000, w: 1920, h: 1080, hasAudio: false, proxyReady: false },
      [HASH_AUD_A]: { ext: 'mp3', durationMs: 8000, hasAudio: true, proxyReady: false },
    },
  });

  const res = compile(
    plan,
    createTestOptions({
      range: { startF: 30, endF: 90 },
      motionFragments: {
        [makeMotionClip().source.hash]:
          '<style>.badge { color: var(--brand-primary, #fff); }</style><div data-composition-id="local"><div id="hero" class="badge">Live</div></div><script>const tl = gsap.timeline({ paused: true }); tl.to("#hero", { opacity: 1, duration: 1 }, 0); window.__timelines["local"] = tl;</script>',
      },
    }),
  );

  assert.equal(res.durationF, 60);
  assert.match(
    res.html,
    /id="c_vid_straddle"[^>]*data-start="0" data-duration="1\.5"[^>]*data-media-start="1\.2" data-playback-rate="2"/u,
  );
  assert.equal(res.warnings.some((w) => w.includes('vid_pending')), true);
  assert.equal(res.audio.clips.length, 1);
  assert.equal(res.audio.clips[0]!.inMs, 600);
  assert.equal(res.audio.clips[0]!.durMs, 2000);
  assert.match(res.html, /\[data-composition-id="m_mot_inlined"\] \.badge/u);
  assert.match(res.html, /id="m_mot_inlined--hero"/u);

  const lint = await lintHyperframeHtml(res.html, { host: 'studio' });
  assert.equal(lint.errorCount, 0);
  assert.equal(lint.warningCount, 0);
});

test('audible video automation, <=512 envelope cap, and script/markup breakout escaping', async () => {
  const densePoints = Array.from({ length: 800 }, (_, i) => ({
    tMs: i * 10,
    v: Number(((i % 100) / 100).toFixed(4)),
  }));
  const capped = capVolumePoints(densePoints);
  assert.equal(capped.length, MAX_AUTOMATION_POINTS);
  assert.deepEqual(capped[0], densePoints[0]);
  assert.deepEqual(capped[capped.length - 1], densePoints[densePoints.length - 1]);
  assert.equal(toVolumeAutomationPayload(densePoints).lanes[0].points.length, MAX_AUTOMATION_POINTS);

  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_m1', kind: 'motion', name: 'M1', order: 1, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_c1', kind: 'caption', name: 'C1', order: 2, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeVideoClip({
        id: 'vid_audible',
        dur: 60,
        muteSource: false,
        fadeInF: 15,
        src: { hash: HASH_VID_A, ext: 'mp4', durationMs: 4000, w: 1920, h: 1080, hasAudio: true },
      }),
      makeMotionClip({
        id: 'mot_xss',
        params: { headline: '</script><img src=x onerror=1>' },
      }),
      makeCaptionClip({
        id: 'cap_xss',
        words: [{ ms: 0, dur: 500, text: '<script>evil()</script>' }],
      }),
    ],
  };
  const res = compile(buildTimelinePlan(timeline), createTestOptions());
  assert.match(res.html, /id="c_vid_audible"[^>]*data-volume="1" data-has-audio="true" data-automation='/u);
  assert.equal(res.audio.clips.length, 1);
  assert.equal(res.audio.clips[0]!.id, 'vid_audible');
  assert.equal(res.html.includes('<script>evil()</script>'), false);
  assert.equal(res.html.includes('</script><img'), false);

  const lint = await lintHyperframeHtml(res.html, { host: 'studio' });
  assert.equal(lint.errorCount, 0);
  assert.equal(lint.warningCount, 0);
});

test('preview data-volume * automation.v matches AudioMixPlan.envelope.v when clip.gain !== 1 and muted video emits data-volume="0"', () => {
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: -6 },
      { id: 'trk_a1', kind: 'music', name: 'A1', order: 1, muted: false, locked: false, gainDb: -6 },
    ],
    clips: [
      makeVideoClip({ id: 'vid_muted', start: 0, dur: 30, gain: 0.7, muteSource: true }),
      makeVideoClip({
        id: 'vid_gain',
        start: 30,
        dur: 60,
        gain: 0.6,
        muteSource: false,
        src: { hash: HASH_VID_A, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: true },
      }),
      makeAudioClip({ id: 'aud_gain', start: 0, dur: 90, gain: 0.8, fadeInF: 15, fadeOutF: 0 }),
    ],
  };
  const res = compile(buildTimelinePlan(timeline), createTestOptions());

  assert.match(res.html, /id="c_vid_muted"[^>]*data-volume="0" data-has-audio="false"/u);

  for (const mixClip of res.audio.clips) {
    const tagRe = new RegExp(`id="c_${mixClip.id}"[^>]*data-volume="([^"]+)"[^>]*data-automation='([^']+)'`, 'u');
    const match = tagRe.exec(res.html);
    assert.notEqual(match, null, `expected data-volume and data-automation for ${mixClip.id}`);
    const dataVolume = Number(match![1]);
    const automation = JSON.parse(match![2]!) as { lanes: Array<{ points: Array<{ t: number; v: number }> }> };
    const lanePoints = automation.lanes[0]!.points;
    assert.equal(dataVolume, 1, `data-volume must be 1 when data-automation carries gain for ${mixClip.id}`);
    assert.equal(lanePoints.length, mixClip.envelope.length);
    for (let i = 0; i < mixClip.envelope.length; i++) {
      assert.equal(dataVolume * lanePoints[i]!.v, mixClip.envelope[i]!.v);
    }
  }
});
