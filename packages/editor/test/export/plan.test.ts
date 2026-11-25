import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildMotionSpans,
  buildTimelinePlan,
  canonicalJson,
  computeExportPlanHash,
  computeVideoKbps,
  estimateExport,
  ExportPlanError,
  planExport,
  resolveExportDimensions,
  sha256Hex,
  specWithoutPaths,
  type Fps,
  type MediaClip,
} from '../../src/index.js';
import {
  createGoldenExportOptions,
  HASH_AUD_A,
  HASH_IMG_A,
  HASH_VID_A,
  HASH_VID_B,
  HASH_VID_C,
  makeAud,
  makeCap,
  makeMot,
  makeVid,
} from './fixtures.js';
import { GOLDEN_EXPORT_CASES } from './golden-cases.js';

const GOLDEN_DIR = fileURLToPath(new URL('./golden', import.meta.url));

function readGoldenJson(filename: string): unknown {
  return JSON.parse(readFileSync(join(GOLDEN_DIR, filename), 'utf8'));
}

test('table-driven export planner goldens (01..09)', () => {
  for (const tc of GOLDEN_EXPORT_CASES) {
    const plan = tc.buildPlan();
    const out = planExport(plan, createGoldenExportOptions(tc.options));
    const expected = readGoldenJson(tc.goldenFile);
    assert.deepEqual(
      { spec: out.spec, motionSpans: out.motionSpans, estimate: out.estimate },
      expected,
      `Golden mismatch in ${tc.name}`,
    );
    assert.equal(out.planHash, sha256Hex(canonicalJson(specWithoutPaths(out.spec, plan))), tc.name);
    assert.equal(out.spec.settings.width % 2, 0, `${tc.name} width must be even`);
    assert.equal(out.spec.settings.height % 2, 0, `${tc.name} height must be even`);
  }
});

test('bitrate formula matches 1080p30, 4K30, 4K60 cap 40000, and 720p60 Standard/Draft', () => {
  const cases: ReadonlyArray<{ label: string; w: number; h: number; fps: Fps; quality: 'standard' | 'draft'; expectedKbps: number }> = [
    { label: '1080p30 standard', w: 1920, h: 1080, fps: 30, quality: 'standard', expectedKbps: 8000 },
    { label: '9:16 1080x1920@30 standard', w: 1080, h: 1920, fps: 30, quality: 'standard', expectedKbps: 8000 },
    { label: '4K30 standard', w: 3840, h: 2160, fps: 30, quality: 'standard', expectedKbps: 32000 },
    { label: '4K60 standard capped at 40000', w: 3840, h: 2160, fps: 60, quality: 'standard', expectedKbps: 40000 },
    { label: '720p60 standard', w: 1280, h: 720, fps: 60, quality: 'standard', expectedKbps: 7111 },
    { label: '720p60 draft', w: 1280, h: 720, fps: 60, quality: 'draft', expectedKbps: 3000 },
    { label: '1080p24 standard', w: 1920, h: 1080, fps: 24, quality: 'standard', expectedKbps: 6400 },
    { label: '1080p25 standard', w: 1920, h: 1080, fps: 25, quality: 'standard', expectedKbps: 6667 },
  ];
  for (const c of cases) {
    assert.equal(computeVideoKbps(c.w, c.h, c.fps, c.quality), c.expectedKbps, c.label);
  }

  assert.deepEqual(resolveExportDimensions(1080, 1920, 'project', 'draft'), { width: 720, height: 1280 });
  assert.deepEqual(resolveExportDimensions(1920, 1080, 'project', 'draft'), { width: 1280, height: 720 });
  // A draft is never larger than the project: capture stays at project size.
  assert.deepEqual(resolveExportDimensions(640, 360, 'project', 'draft'), { width: 640, height: 360 });
  assert.deepEqual(resolveExportDimensions(720, 1280, 'project', 'draft'), { width: 720, height: 1280 });
  const oddScaled = resolveExportDimensions(1000, 1778, '720p', 'standard');
  assert.equal(oddScaled.width % 2, 0);
  assert.equal(oddScaled.height % 2, 0);
});

test('audio items enforce 64-clip cap and refuse 1000 audio clips with code limit', () => {
  const makeAudioBatch = (count: number): MediaClip[] =>
    Array.from({ length: count }, (_, idx) =>
      makeAud({ id: `aud_${idx}`, track: 'trk_a1', start: idx * 10, dur: 10, src: { hash: HASH_AUD_A, ext: 'mp3', durationMs: 5000, hasAudio: true } }),
    );
  const ok64 = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 'trk_a1', kind: 'music', name: 'Music', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: makeAudioBatch(64),
  });
  assert.equal(planExport(ok64).spec.audio.length, 64);

  for (const count of [65, 1000]) {
    const overLimit = buildTimelinePlan({
      settings: { width: 1920, height: 1080, fps: 30 },
      tracks: [{ id: 'trk_a1', kind: 'music', name: 'Music', order: 0, muted: false, locked: false, gainDb: 0 }],
      clips: makeAudioBatch(count),
    });
    assert.throws(
      () => planExport(overLimit),
      (err: unknown) => err instanceof ExportPlanError && err.code === 'limit',
      `Expected limit refusal for ${count} audio clips`,
    );
  }
});

test('motion spans merge <= 30 frame gaps, split >= 31 frame gaps, and set opaque on full-frame coverage', () => {
  const merged30 = buildMotionSpans([
    makeMot({ id: 'mot_a', start: 0, dur: 60, scope: 'overlay' }),
    makeCap({ id: 'cap_b', start: 90, dur: 60 }),
  ]);
  assert.deepEqual(merged30, [
    { index: 0, startF: 0, endF: 150, opaque: false, clipIds: ['mot_a', 'cap_b'] },
  ]);

  const split31 = buildMotionSpans([
    makeMot({ id: 'mot_a', start: 0, dur: 60, scope: 'overlay' }),
    makeMot({ id: 'mot_b', start: 91, dur: 60, scope: 'overlay' }),
  ]);
  assert.deepEqual(split31, [
    { index: 0, startF: 0, endF: 60, opaque: false, clipIds: ['mot_a'] },
    { index: 1, startF: 91, endF: 151, opaque: false, clipIds: ['mot_b'] },
  ]);

  const fullOpaque = buildMotionSpans([
    makeMot({ id: 'mot_full_1', start: 0, dur: 60, scope: 'full' }),
    makeMot({ id: 'mot_full_2', start: 60, dur: 60, scope: 'full' }),
    makeCap({ id: 'cap_over_full', start: 20, dur: 40 }),
  ]);
  assert.deepEqual(fullOpaque, [
    {
      index: 0,
      startF: 0,
      endF: 120,
      opaque: true,
      clipIds: ['mot_full_1', 'cap_over_full', 'mot_full_2'],
    },
  ]);

  const fullWithGap = buildMotionSpans([
    makeMot({ id: 'mot_full_1', start: 0, dur: 60, scope: 'full' }),
    makeMot({ id: 'mot_full_2', start: 80, dur: 60, scope: 'full' }),
  ]);
  assert.equal(fullWithGap.length, 1);
  assert.equal(fullWithGap[0]!.opaque, false, 'Uncovered gap inside merged span must stay transparent');
});

test('Track 0 backdrop + Track 1 video + Track 2 caption partitions zOrder: 0 vs topmost and changes planHash', () => {
  const backdropPlan = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_bg', kind: 'motion', name: 'Backdrop', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_v1', kind: 'video', name: 'Video', order: 1, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_c1', kind: 'caption', name: 'Captions', order: 2, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeMot({ id: 'mot_bg', track: 'trk_bg', start: 0, dur: 90, scope: 'full' }),
      makeVid({ id: 'vid_fg', track: 'trk_v1', start: 0, dur: 90 }),
      makeCap({ id: 'cap_top', track: 'trk_c1', start: 15, dur: 60 }),
    ],
  });
  const outBelow = planExport(backdropPlan, { jobDir: '/tmp/job' });
  assert.deepEqual(outBelow.motionSpans, [
    { index: 0, startF: 0, endF: 90, opaque: true, clipIds: ['mot_bg'], zOrder: 0 },
    { index: 1, startF: 15, endF: 75, opaque: false, clipIds: ['cap_top'] },
  ]);
  assert.deepEqual(outBelow.spec.overlays, [
    { file: '/tmp/job/ov0.mov', startF: 0, endF: 90, zOrder: 0 },
    { file: '/tmp/job/ov1.mov', startF: 15, endF: 75 },
  ]);
  assert.equal(outBelow.planHash, computeExportPlanHash(outBelow.spec, backdropPlan));

  const foregroundPlan = buildTimelinePlan({
    settings: backdropPlan.settings,
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'Video', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_bg', kind: 'motion', name: 'Motion', order: 1, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_c1', kind: 'caption', name: 'Captions', order: 2, muted: false, locked: false, gainDb: 0 },
    ],
    clips: backdropPlan.clips,
  });
  const outAbove = planExport(foregroundPlan, { jobDir: '/tmp/job' });
  assert.equal(outAbove.motionSpans.length, 1);
  assert.equal(outAbove.motionSpans[0]!.zOrder, undefined);
  assert.notEqual(outBelow.planHash, outAbove.planHash);
});

test('planHash = sha256(canonical(spec without paths)) is path-independent and edit-sensitive', () => {
  const basePlan = buildTimelinePlan(
    {
      settings: { width: 1920, height: 1080, fps: 30 },
      tracks: [
        { id: 'trk_v1', kind: 'video', name: 'Video', order: 0, muted: false, locked: false, gainDb: 0 },
        { id: 'trk_m1', kind: 'motion', name: 'Motion', order: 1, muted: false, locked: false, gainDb: 0 },
        { id: 'trk_c1', kind: 'caption', name: 'Caption', order: 2, muted: false, locked: false, gainDb: 0 },
        { id: 'trk_a1', kind: 'music', name: 'Music', order: 3, muted: false, locked: false, gainDb: 0 },
      ],
      clips: [
        makeVid({ id: 'vid_1', start: 0, dur: 90 }),
        makeMot({ id: 'mot_1', start: 10, dur: 30 }),
        makeCap({ id: 'cap_1', start: 20, dur: 20 }),
        makeAud({ id: 'aud_1', start: 0, dur: 90 }),
      ],
    },
    {
      brand: { colors: { primary: '#ffffff' }, fonts: [{ family: 'Brand', hash: '6'.repeat(40), ext: 'ttf' }] },
      media: { [HASH_VID_A]: { ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false, proxyReady: false } },
    },
  );

  const outA = planExport(basePlan, {
    roots: ['/vol/a'],
    jobDir: '/tmp/job-a',
    outDir: '/Users/a/Downloads',
    name: 'first-name',
    resolvePath: (s) => `/vol/a/${s.hash}.${s.ext}`,
    resolveOverlayFile: (s) => `/tmp/job-a/custom-${s.index}.mov`,
  });
  const outB = planExport(basePlan, {
    roots: ['/vol/b', '/vol/c'],
    jobDir: '/var/tmp/job-b',
    outDir: '/Users/b/Desktop',
    name: 'second-name',
    resolvePath: (s) => `/vol/b/sub/${s.hash}.${s.ext}`,
    resolveOverlayFile: (s) => `/var/tmp/job-b/ov_${s.index}.mov`,
  });

  assert.equal(outA.planHash, outB.planHash);
  assert.equal(outA.planHash, computeExportPlanHash(outB.spec, basePlan));

  const proxyReadyFlipped = buildTimelinePlan(
    { settings: basePlan.settings, tracks: basePlan.tracks, clips: basePlan.clips },
    {
      brand: basePlan.brand,
      media: { [HASH_VID_A]: { ext: 'mp4', durationMs: 5000, w: 1920, h: 1080, hasAudio: false, proxyReady: true } },
    },
  );
  assert.equal(planExport(proxyReadyFlipped).planHash, outA.planHash, 'proxyReady must not perturb planHash');

  const rebuild = (clips: typeof basePlan.clips, brand = basePlan.brand) =>
    buildTimelinePlan({ settings: basePlan.settings, tracks: basePlan.tracks, clips }, { brand, media: basePlan.media });

  const editVariants: ReadonlyArray<[string, ReturnType<typeof rebuild>]> = [
    ['trim dur', rebuild([makeVid({ id: 'vid_1', start: 0, dur: 91 }), basePlan.clips[1]!, basePlan.clips[2]!, basePlan.clips[3]!])],
    ['replace visual source', rebuild([makeVid({ id: 'vid_1', start: 0, dur: 90, src: { hash: HASH_VID_B, ext: 'mp4', hasAudio: false } }), basePlan.clips[1]!, basePlan.clips[2]!, basePlan.clips[3]!])],
    ['replace audio source', rebuild([basePlan.clips[0]!, basePlan.clips[1]!, basePlan.clips[2]!, makeAud({ id: 'aud_1', start: 0, dur: 90, src: { hash: HASH_VID_C, ext: 'mp3', hasAudio: true } })])],
    ['motion params', rebuild([basePlan.clips[0]!, makeMot({ id: 'mot_1', start: 10, dur: 30, params: { headline: 'Updated' } }), basePlan.clips[2]!, basePlan.clips[3]!])],
    ['motion source.hash', rebuild([basePlan.clips[0]!, makeMot({ id: 'mot_1', start: 10, dur: 30, source: { hash: HASH_VID_C, ext: 'html', bytes: 512 } }), basePlan.clips[2]!, basePlan.clips[3]!])],
    ['motion assets', rebuild([basePlan.clips[0]!, makeMot({ id: 'mot_1', start: 10, dur: 30, assets: { hero: { hash: HASH_IMG_A, ext: 'png' } } }), basePlan.clips[2]!, basePlan.clips[3]!])],
    ['motion scope/opaque', rebuild([basePlan.clips[0]!, makeMot({ id: 'mot_1', start: 10, dur: 30, scope: 'full' }), basePlan.clips[2]!, basePlan.clips[3]!])],
    ['caption words', rebuild([basePlan.clips[0]!, basePlan.clips[1]!, makeCap({ id: 'cap_1', start: 20, dur: 20, words: [{ ms: 0, dur: 400, text: 'Changed' }] }), basePlan.clips[3]!])],
    ['caption style', rebuild([basePlan.clips[0]!, basePlan.clips[1]!, makeCap({ id: 'cap_1', start: 20, dur: 20, style: 'karaoke' }), basePlan.clips[3]!])],
    ['caption position/scale/color', rebuild([basePlan.clips[0]!, basePlan.clips[1]!, makeCap({ id: 'cap_1', start: 20, dur: 20, position: 'top', scale: 1.5, colorToken: 'accent' }), basePlan.clips[3]!])],
    ['overlay brand colors', rebuild(basePlan.clips, { ...basePlan.brand, colors: { primary: '#000000' } })],
    ['overlay brand fonts', rebuild(basePlan.clips, { ...basePlan.brand, fonts: [{ family: 'Brand', hash: HASH_VID_C, ext: 'ttf' }] })],
  ];
  for (const [label, edited] of editVariants) {
    assert.notEqual(
      planExport(edited, { resolvePath: (s) => `/vol/a/${s.hash}.${s.ext}` }).planHash,
      outA.planHash,
      `planHash must detect edit: ${label}`,
    );
  }
  assert.notEqual(planExport(basePlan, { quality: 'draft' }).planHash, outA.planHash);
});

test('estimateExport computes estSeconds, estPeakMb (220 vs 550 with motion), motionSeconds, and bytes', () => {
  const noMotion = estimateExport({ durationF: 900, fps: 30, videoKbps: 8000 });
  assert.deepEqual(noMotion, {
    estSeconds: 4.5,
    estPeakMb: 220,
    motionSeconds: 0,
    bytes: 30720000,
  });

  const withMotion = estimateExport({
    durationF: 900,
    fps: 30,
    videoKbps: 8000,
    motionSpans: [{ startF: 30, endF: 180 }],
  });
  assert.deepEqual(withMotion, {
    estSeconds: 11.5,
    estPeakMb: 550,
    motionSeconds: 5,
    bytes: 30720000,
  });
});
