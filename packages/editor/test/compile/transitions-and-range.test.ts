import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintHyperframeHtml } from '@hyperframes/lint';
import {
  buildTimelinePlan,
  compile,
  type StillMotion,
  type Timeline,
  type TransitionKind,
} from '../../src/index.js';
import {
  createTestOptions,
  HASH_VID_B,
  makeImageClip,
  makeVideoClip,
} from './fixtures.js';

test('stillMotion emits expected linear tweens for zoom-in, zoom-out, pan-left, pan-right, and none', async () => {
  const cases: Array<{ mode: StillMotion; expected: RegExp | null }> = [
    {
      mode: 'zoom-in',
      expected: /tl\.fromTo\("#c_img_1", \{ scale: 1 \}, \{ scale: 1\.12, duration: 2, ease: "none" \}, 3\);/u,
    },
    {
      mode: 'zoom-out',
      expected: /tl\.fromTo\("#c_img_1", \{ scale: 1\.12 \}, \{ scale: 1, duration: 2, ease: "none" \}, 3\);/u,
    },
    {
      mode: 'pan-left',
      expected: /tl\.fromTo\("#c_img_1", \{ scale: 1\.12, xPercent: 3 \}, \{ scale: 1\.12, xPercent: -3, duration: 2, ease: "none" \}, 3\);/u,
    },
    {
      mode: 'pan-right',
      expected: /tl\.fromTo\("#c_img_1", \{ scale: 1\.12, xPercent: -3 \}, \{ scale: 1\.12, xPercent: 3, duration: 2, ease: "none" \}, 3\);/u,
    },
    { mode: 'none', expected: null },
  ];

  for (const { mode, expected } of cases) {
    const timeline: Timeline = {
      settings: { width: 1920, height: 1080, fps: 30 },
      tracks: [{ id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 }],
      clips: [makeVideoClip({ inMs: 0 }), makeImageClip({ stillMotion: mode })],
    };
    const res = compile(buildTimelinePlan(timeline), createTestOptions());
    if (expected) {
      assert.match(res.html, expected, `missing expected tween for stillMotion=${mode}`);
    } else {
      assert.equal(res.html.includes('#c_img_1'), false);
    }
    const lint = await lintHyperframeHtml(res.html, { host: 'studio' });
    assert.equal(lint.errorCount, 0);
    assert.equal(lint.warningCount, 0);
  }
});

test('all transition kinds (dissolve, fade-black, wipe-left, wipe-right, slide-left, slide-right) emit valid tweens', async () => {
  const expectedByKind: Record<TransitionKind, RegExp[]> = {
    dissolve: [/tl\.fromTo\("#w_vid_2", \{ opacity: 0 \}, \{ opacity: 1, duration: 0\.4, ease: "none" \}, 1\.6\);/u],
    'fade-black': [
      /tl\.to\("#w_vid_1", \{ opacity: 0, duration: 0\.2, ease: "none" \}, 1\.6\);/u,
      /tl\.fromTo\("#w_vid_2", \{ opacity: 0 \}, \{ opacity: 0, duration: 0\.2, ease: "none" \}, 1\.6\);/u,
      /tl\.fromTo\("#w_vid_2", \{ opacity: 0 \}, \{ opacity: 1, duration: 0\.2, ease: "none", immediateRender: false \}, 1\.8\);/u,
    ],
    'wipe-left': [
      /tl\.fromTo\("#w_vid_2", \{ clipPath: "inset\(0% 0% 0% 100%\)" \}, \{ clipPath: "inset\(0% 0% 0% 0%\)", duration: 0\.4, ease: "none" \}, 1\.6\);/u,
    ],
    'wipe-right': [
      /tl\.fromTo\("#w_vid_2", \{ clipPath: "inset\(0% 100% 0% 0%\)" \}, \{ clipPath: "inset\(0% 0% 0% 0%\)", duration: 0\.4, ease: "none" \}, 1\.6\);/u,
    ],
    'slide-left': [
      /tl\.to\("#w_vid_1", \{ xPercent: -100, duration: 0\.4, ease: "none" \}, 1\.6\);/u,
      /tl\.fromTo\("#w_vid_2", \{ xPercent: 100 \}, \{ xPercent: 0, duration: 0\.4, ease: "none" \}, 1\.6\);/u,
    ],
    'slide-right': [
      /tl\.to\("#w_vid_1", \{ xPercent: 100, duration: 0\.4, ease: "none" \}, 1\.6\);/u,
      /tl\.fromTo\("#w_vid_2", \{ xPercent: -100 \}, \{ xPercent: 0, duration: 0\.4, ease: "none" \}, 1\.6\);/u,
    ],
  };

  for (const [kind, patterns] of Object.entries(expectedByKind) as Array<[TransitionKind, RegExp[]]>) {
    const timeline: Timeline = {
      settings: { width: 1920, height: 1080, fps: 30 },
      tracks: [{ id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 }],
      clips: [
        makeVideoClip({ id: 'vid_1', start: 0, dur: 60, inMs: 0 }),
        makeVideoClip({
          id: 'vid_2',
          start: 48,
          dur: 60,
          inMs: 0,
          src: { hash: HASH_VID_B, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false },
          transition: { kind, frames: 12 },
        }),
      ],
    };
    const res = compile(buildTimelinePlan(timeline), createTestOptions());
    for (const pattern of patterns) {
      assert.match(res.html, pattern, `transition ${kind} missing expected pattern ${String(pattern)}`);
    }
    const lint = await lintHyperframeHtml(res.html, { host: 'studio' });
    assert.equal(lint.errorCount, 0);
    assert.equal(lint.warningCount, 0);
  }
});

test('range-cropped transitions interpolate over remaining [p0, p1] window when startF or endF lands mid-transition', async () => {
  const makePair = (kind: TransitionKind): Timeline => ({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: [
      makeVideoClip({ id: 'c1', start: 0, dur: 60, inMs: 0 }),
      makeVideoClip({
        id: 'c2',
        start: 48,
        dur: 60,
        inMs: 0,
        src: { hash: HASH_VID_B, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false },
        transition: { kind, frames: 12 },
      }),
    ],
  });

  const midDissolve = compile(
    buildTimelinePlan(makePair('dissolve')),
    createTestOptions({ range: { startF: 54, endF: 90 } }),
  );
  assert.match(
    midDissolve.html,
    /tl\.fromTo\("#w_c2", \{ opacity: 0\.5 \}, \{ opacity: 1, duration: 0\.2, ease: "none" \}, 0\);/u,
  );

  const endCroppedSlide = compile(
    buildTimelinePlan(makePair('slide-left')),
    createTestOptions({ range: { startF: 51, endF: 57 } }),
  );
  assert.match(
    endCroppedSlide.html,
    /tl\.fromTo\("#w_c1", \{ xPercent: -25 \}, \{ xPercent: -75, duration: 0\.2, ease: "none" \}, 0\);/u,
  );
  assert.match(
    endCroppedSlide.html,
    /tl\.fromTo\("#w_c2", \{ xPercent: 75 \}, \{ xPercent: 25, duration: 0\.2, ease: "none" \}, 0\);/u,
  );

  const midFadeBlack = compile(
    buildTimelinePlan(makePair('fade-black')),
    createTestOptions({ range: { startF: 54, endF: 90 } }),
  );
  assert.match(
    midFadeBlack.html,
    /tl\.fromTo\("#w_c1", \{ opacity: 0 \}, \{ opacity: 0, duration: 0\.2, ease: "none" \}, 0\);/u,
  );
  assert.match(
    midFadeBlack.html,
    /tl\.fromTo\("#w_c2", \{ opacity: 0 \}, \{ opacity: 1, duration: 0\.2, ease: "none" \}, 0\);/u,
  );

  for (const doc of [midDissolve.html, endCroppedSlide.html, midFadeBlack.html]) {
    const lint = await lintHyperframeHtml(doc, { host: 'studio' });
    assert.equal(lint.errorCount, 0);
    assert.equal(lint.warningCount, 0);
  }
});
