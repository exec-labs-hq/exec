import assert from 'node:assert/strict';
import test from 'node:test';

import { compile } from '../src/compile/compile.js';
import { computeExportPlanHash, specWithoutPaths } from '../src/export/hash.js';
import { planExport } from '../src/export/plan.js';
import { validate } from '../src/model/invariants.js';
import { buildTimelinePlan } from '../src/model/plan.js';
import { computeVisibleBeatRanges, quantizeRangeToFrames } from '../src/model/time.js';
import type { MotionBeat, MotionClip } from '../src/model/types.js';

const SRC_HASH = '1111111111111111111111111111111111111111';
const FONT_HASH = '2222222222222222222222222222222222222222';

function makeMotionClip(overrides: Partial<MotionClip> = {}): MotionClip {
  return {
    id: 'm1',
    type: 'motion',
    track: 't_motion',
    start: 0,
    dur: 117,
    blockId: null,
    source: { hash: SRC_HASH, ext: 'html', bytes: 120 * 1024 },
    revision: 1,
    params: { title: 'Hello' },
    paramDefs: [{ key: 'title', type: 'text', label: 'Title', default: 'Hello' }],
    assets: { __font_0: { hash: FONT_HASH, ext: 'woff2', bytes: 12000 } },
    scope: 'full',
    ...overrides,
  };
}

test('quantizeRangeToFrames preserves exact boundaries with zero gap and zero overlap', () => {
  const a = quantizeRangeToFrames(0, 3.913, 30);
  const b = quantizeRangeToFrames(3.913, 57.087, 30);
  assert.deepEqual(a, { startF: 0, endF: 117, durF: 117 });
  assert.deepEqual(b, { startF: 117, endF: 1830, durF: 1713 });
  assert.equal(a.endF, b.startF);
});

test('computeVisibleBeatRanges handles full, split, moved, and trimmed clips', () => {
  const beats: MotionBeat[] = [
    { id: 'b1', label: 'Intro', startMs: 0, durationMs: 3913 },
    { id: 'b2', label: 'Main', startMs: 3913, durationMs: 6087 },
    { id: 'b3', label: 'Outro', startMs: 10000, durationMs: 5000 },
  ];

  const full = computeVisibleBeatRanges({ start: 0, dur: 450, inMs: 0, beats }, 30);
  assert.equal(full.length, 3);
  assert.equal(full[0]!.startF, 0);
  assert.equal(full[0]!.endF, 117);
  assert.equal(full[0]!.clippedStart, false);
  assert.equal(full[0]!.clippedEnd, false);

  const split = computeVisibleBeatRanges({ start: 117, dur: 333, inMs: 3913, beats }, 30);
  assert.deepEqual(split.map((b) => b.id), ['b2', 'b3']);
  assert.equal(split[0]!.startF, 117);
  assert.equal(split[0]!.clippedStart, false);

  const moved = computeVisibleBeatRanges({ start: 60, dur: 333, inMs: 3913, beats }, 30);
  assert.equal(moved[0]!.startF, 60);

  const trimmed = computeVisibleBeatRanges({ start: 0, dur: 120, inMs: 2000, beats }, 30);
  assert.deepEqual(trimmed.map((b) => b.id), ['b1', 'b2']);
  assert.equal(trimmed[0]!.clippedStart, true);
  assert.equal(trimmed[0]!.clippedEnd, false);
  assert.equal(trimmed[1]!.clippedStart, false);
  assert.equal(trimmed[1]!.clippedEnd, true);
});

test('compile namespaces unquoted IDs, emits playback-start, resolves managed fonts, and hashes motion changes', () => {
  const plan = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 't_motion', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: [
      makeMotionClip({ id: 'm1', start: 0, dur: 117, inMs: 0, sourceDurationMs: 61000 }),
      makeMotionClip({ id: 'm2', start: 117, dur: 180, inMs: 3913, sourceDurationMs: 61000 }),
    ],
  });

  const fragmentHtml = `
    <style>@font-face { font-family: Test; src: url("__EXEC_ASSET___font_0__") format("woff2"); }</style>
    <div id=opening-ribbon>id=opening-ribbon</div>
  `;

  const result = compile(plan, {
    mode: 'preview',
    motionFragments: { [SRC_HASH]: fragmentHtml },
    resolveMedia: (src) => `/media/${src.hash}.${src.ext}`,
    resolveVendor: (name) => `/vendor/${name}.js`,
  });

  assert.match(result.html, /id="m_m1--opening-ribbon"/);
  assert.match(result.html, /id="m_m2--opening-ribbon"/);
  assert.match(result.html, />id=opening-ribbon</);
  assert.match(result.html, /data-playback-start="3\.913" data-media-start="3\.913"/);
  assert.match(result.html, /url\("\/media\/2222222222222222222222222222222222222222\.woff2"\)/);
  assert.doesNotMatch(result.html, /__font_0/);

  const baseExport = planExport(plan);
  const baseHash = computeExportPlanHash(baseExport.spec, plan);

  const changedInMs = structuredClone(plan);
  (changedInMs.clips[1] as MotionClip).inMs = 4500;
  assert.notEqual(computeExportPlanHash(baseExport.spec, changedInMs), baseHash);

  const changedRev = structuredClone(plan);
  (changedRev.clips[0] as MotionClip).revision = 2;
  assert.notEqual(computeExportPlanHash(baseExport.spec, changedRev), baseHash);

  const changedParams = structuredClone(plan);
  (changedParams.clips[0] as MotionClip).params.title = 'World';
  assert.notEqual(computeExportPlanHash(baseExport.spec, changedParams), baseHash);

  const changedAssets = structuredClone(plan);
  (changedAssets.clips[0] as MotionClip).assets.__font_0 = { hash: '3333333333333333333333333333333333333333', ext: 'woff2' };
  assert.notEqual(computeExportPlanHash(baseExport.spec, changedAssets), baseHash);

  const stripped = specWithoutPaths(baseExport.spec, plan);
  assert.equal(stripped.motionClips?.[1]?.inMs, 3913);
});

test('invariants validates motion metadata and deduplicates totalMotionBytes by source hash', () => {
  const tracks = [{ id: 't_motion', kind: 'motion' as const, name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 }];
  const settings = { width: 1920, height: 1080, fps: 30 as const };

  const validClips = Array.from({ length: 40 }, (_, i) =>
    makeMotionClip({
      id: `m_${i}`,
      start: i * 10,
      dur: 10,
      inMs: i * 333.33,
      sourceDurationMs: 61000,
      sourcePath: 'compositions/glean-film.html',
      beats: [{ id: 'b1', label: 'Intro', startMs: 0, durationMs: 3000 }],
    }),
  );
  // 40 * 120 KiB = 4.8 MiB > 4 MiB, but deduplicated by hash it is 120 KiB.
  assert.deepEqual(validate({ settings, tracks, clips: validClips }), []);

  const badInMs = validate({
    settings,
    tracks,
    clips: [makeMotionClip({ inMs: -1 })],
  });
  assert.ok(badInMs.some((v) => v.code === 'range'));

  const badPath = validate({
    settings,
    tracks,
    clips: [makeMotionClip({ sourcePath: '../escape.html' })],
  });
  assert.ok(badPath.some((v) => v.code === 'motion'));
});
