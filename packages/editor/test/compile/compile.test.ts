import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { lintHyperframeHtml } from '@hyperframes/lint';
import {
  buildCompositionCsp,
  buildTimelinePlan,
  compile,
  CompileError,
  MAX_AUTOMATION_POINTS,
  type CompileOptions,
  type MediaUse,
  type VendorAssetName,
} from '../../src/index.js';
import {
  buildGoldenDissolvePlan,
  buildGoldenOneVideoPlan,
  buildGoldenRangeCapturePlan,
  buildGoldenVerticalPlan,
  buildGoldenVideoMotionMusicPlan,
  buildGoldenVideoPlusImagePlan,
  createTestOptions,
  HASH_AUD_A,
  HASH_FONT_A,
  HASH_IMG_A,
  HASH_VID_A,
  HASH_VID_B,
  makeVideoClip,
} from './fixtures.js';

const GOLDEN_DIR = fileURLToPath(new URL('./golden', import.meta.url));

function readGolden(name: string): string {
  return readFileSync(join(GOLDEN_DIR, name), 'utf8');
}

async function assertLintClean(html: string, label: string): Promise<void> {
  const res = await lintHyperframeHtml(html, { host: 'studio' });
  assert.equal(
    res.errorCount,
    0,
    `${label} lint errors: ${JSON.stringify(res.findings)}`,
  );
  assert.equal(
    res.warningCount,
    0,
    `${label} lint warnings: ${JSON.stringify(res.findings)}`,
  );
}

test('compile throws CompileError with violation code when plan fails validate()', () => {
  const base = buildGoldenOneVideoPlan();

  const badIdPlan = {
    ...base,
    clips: [makeVideoClip({ id: 'invalid clip id!' })],
  };
  assert.throws(
    () => compile(badIdPlan, createTestOptions()),
    (err: unknown) => {
      assert.equal(err instanceof CompileError, true);
      assert.equal((err as CompileError).code, 'id');
      assert.equal((err as CompileError).id, 'invalid clip id!');
      return true;
    },
  );

  const badOverlapPlan = {
    ...base,
    clips: [
      makeVideoClip({ id: 'c1', start: 0, dur: 60 }),
      makeVideoClip({ id: 'c2', start: 30, dur: 60 }),
    ],
  };
  assert.throws(
    () => compile(badOverlapPlan, createTestOptions()),
    (err: unknown) => err instanceof CompileError && err.code === 'overlap',
  );

  assert.throws(
    () => compile(base, createTestOptions({ range: { startF: 30, endF: 30 } })),
    (err: unknown) => err instanceof CompileError && err.code === 'range',
  );
});

test('csp is target-aware: player omits unsafe-inline/blob/data/file in script-src and capture locks to execmedia:', () => {
  const playerCsp = buildCompositionCsp('player');
  assert.equal(playerCsp, buildCompositionCsp());
  assert.match(playerCsp, /default-src 'none'/u);
  assert.match(playerCsp, /connect-src 'none'/u);
  assert.match(playerCsp, /frame-src 'none'/u);
  assert.match(playerCsp, /object-src 'none'/u);
  assert.match(playerCsp, /worker-src 'none'/u);
  assert.match(playerCsp, /script-src 'self' exec-studio: tauri: http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/u);
  assert.doesNotMatch(playerCsp, /script-src[^;]*'unsafe-inline'/u);
  assert.doesNotMatch(playerCsp, /script-src[^;]*(?:blob:|data:|file:)/u);
  assert.doesNotMatch(playerCsp, /(?:img-src|media-src|font-src)[^;]*(?:file:|127\.0\.0\.1|localhost)/u);
  assert.doesNotMatch(playerCsp, /https:/u);

  const captureCsp = buildCompositionCsp('capture');
  assert.match(captureCsp, /script-src 'unsafe-inline' 'self' execmedia:/u);
  assert.match(captureCsp, /style-src 'unsafe-inline' 'self' execmedia:/u);
  assert.match(captureCsp, /img-src 'self' data: blob: execmedia:/u);
  assert.match(captureCsp, /media-src 'self' blob: execmedia:/u);
  assert.match(captureCsp, /font-src 'self' data: execmedia:/u);
  assert.doesNotMatch(captureCsp, /exec-studio:|tauri:|localhost|127\.0\.0\.1|file:/u);

  const compiledPlayer = compile(buildGoldenOneVideoPlan(), createTestOptions());
  assert.equal(
    compiledPlayer.html.includes(`<meta http-equiv="Content-Security-Policy" content="${playerCsp}">`),
    true,
  );
  assert.equal(compiledPlayer.html.includes('video.clip, img.clip'), false);

  const compiledCapture = compile(buildGoldenRangeCapturePlan(), createTestOptions({ target: 'capture', range: { startF: 30, endF: 90 } }));
  assert.equal(
    compiledCapture.html.includes(`<meta http-equiv="Content-Security-Policy" content="${captureCsp}">`),
    true,
  );
});

test('compile is byte-identical across repeated runs and shuffled object key orders', () => {
  const planA = buildGoldenVideoMotionMusicPlan();
  const res1 = compile(planA, createTestOptions());
  const res2 = compile(planA, createTestOptions());
  assert.equal(res1.html, res2.html);
  assert.deepEqual(res1.audio, res2.audio);
  assert.equal(res1.planHash, res2.planHash);
  assert.deepEqual(res1.media, res2.media);

  const timelineShuffled = {
    settings: { width: 1080, height: 1920, fps: 30 as const },
    tracks: [{ id: 'trk_v1', kind: 'video' as const, name: 'Vertical', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: [makeVideoClip({ dur: 60, inMs: 0, fit: 'contain' })],
  };
  const brandA = buildTimelinePlan(timelineShuffled, {
    brand: {
      colors: { primary: '#f5f5f7', accent: '#3b82f6' },
      fonts: [{ family: 'BrandSans', hash: HASH_FONT_A, ext: 'ttf' }],
    },
  });
  const brandB = buildTimelinePlan(timelineShuffled, {
    brand: {
      colors: { accent: '#3b82f6', primary: '#f5f5f7' },
      fonts: [{ family: 'BrandSans', hash: HASH_FONT_A, ext: 'ttf' }],
    },
  });
  const outA = compile(brandA, createTestOptions());
  const outB = compile(brandB, createTestOptions());
  assert.equal(outA.html, outB.html);
  assert.equal(outA.planHash, outB.planHash);
});

test('golden 01: one video clip uses proxy in preview when proxyReady and media in export', async () => {
  const plan = buildGoldenOneVideoPlan();
  const previewCalls: { media: Array<{ hash: string; ext: string; use: MediaUse }>; vendor: VendorAssetName[] } = {
    media: [],
    vendor: [],
  };
  const preview = compile(plan, createTestOptions({ mode: 'preview' }, previewCalls));
  assert.equal(preview.html, readGolden('01-single-video.html'));
  assert.equal(preview.durationF, 90);
  assert.equal(preview.planHash, plan.planHash);
  assert.deepEqual(previewCalls.media, [{ hash: HASH_VID_A, ext: 'mp4', use: 'proxy' }]);
  assert.deepEqual(preview.audio, { clips: [], sampleRate: 48000 });
  await assertLintClean(preview.html, 'golden 01 preview');

  const exportCalls: { media: Array<{ hash: string; ext: string; use: MediaUse }>; vendor: VendorAssetName[] } = {
    media: [],
    vendor: [],
  };
  const exported = compile(plan, createTestOptions({ mode: 'export' }, exportCalls));
  assert.deepEqual(exportCalls.media, [{ hash: HASH_VID_A, ext: 'mp4', use: 'media' }]);
  assert.equal(
    exported.html.includes(`exec-studio://proj_test/media/${HASH_VID_A}.mp4`),
    true,
  );
  await assertLintClean(exported.html, 'golden 01 export');
});

test('golden 02 & 03: video + image stillMotion and dissolve transition match goldens and lint cleanly', async () => {
  const plan2 = buildGoldenVideoPlusImagePlan();
  const res2 = compile(plan2, createTestOptions());
  assert.equal(res2.html, readGolden('02-video-plus-image.html'));
  assert.equal(res2.durationF, 150);
  assert.deepEqual(
    res2.media.map((m) => m.hash),
    [HASH_VID_A, HASH_IMG_A],
  );
  await assertLintClean(res2.html, 'golden 02');

  const plan3 = buildGoldenDissolvePlan();
  const res3 = compile(plan3, createTestOptions());
  assert.equal(res3.html, readGolden('03-dissolve.html'));
  assert.equal(res3.durationF, 108);
  assert.deepEqual(
    res3.media.map((m) => m.hash),
    [HASH_VID_A, HASH_VID_B],
  );
  await assertLintClean(res3.html, 'golden 03');
});

test('golden 04, 05 & 06: motion + music automation, 9:16 vertical brand, and capture range match goldens', async () => {
  const plan4 = buildGoldenVideoMotionMusicPlan();
  const res4 = compile(plan4, createTestOptions());
  assert.equal(res4.html, readGolden('04-video-motion-music.html'));
  assert.equal(res4.audio.sampleRate, 48000);
  assert.equal(res4.audio.clips.length, 1);
  assert.deepEqual(res4.audio.clips[0], {
    id: 'aud_1',
    hash: HASH_AUD_A,
    ext: 'mp3',
    startMs: 0,
    inMs: 0,
    durMs: 5000,
    speed: 1,
    envelope: [
      { tMs: 0, v: 0 },
      { tMs: 500, v: 0.40095 },
      { tMs: 4000, v: 0.40095 },
      { tMs: 5000, v: 0 },
    ],
  });
  assert.equal(res4.audio.clips[0]!.envelope.length <= MAX_AUTOMATION_POINTS, true);
  await assertLintClean(res4.html, 'golden 04');

  const plan5 = buildGoldenVerticalPlan();
  const res5 = compile(plan5, createTestOptions());
  assert.equal(res5.html, readGolden('05-vertical-9x16.html'));
  assert.equal(res5.durationF, 60);
  assert.deepEqual(
    res5.media.map((m) => m.hash),
    [HASH_FONT_A, HASH_VID_A],
  );
  await assertLintClean(res5.html, 'golden 05');

  const plan6 = buildGoldenRangeCapturePlan();
  const opts6: CompileOptions = createTestOptions({
    target: 'capture',
    range: { startF: 30, endF: 90 },
  });
  const res6 = compile(plan6, opts6);
  assert.equal(res6.html, readGolden('06-range-capture.html'));
  assert.equal(res6.durationF, 60);
  assert.deepEqual(res6.audio, { clips: [], sampleRate: 48000 });
  assert.equal(res6.html.includes('<video'), false);
  assert.equal(res6.html.includes('<audio'), false);
  assert.equal(res6.html.includes('<img'), false);
  await assertLintClean(res6.html, 'golden 06');
});
