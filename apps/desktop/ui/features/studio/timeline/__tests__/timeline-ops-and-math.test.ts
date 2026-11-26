import { describe, expect, it } from 'vitest';
import type { Clip, MediaClip, Timeline, Track } from 'exec-video/model';
import { buildClipRangeOps } from '../model/clip-range.js';
import { TRACK_ROW_HEIGHT, VIDEO_TRACK_ROW_HEIGHT } from '../model/layout.js';
import {
  buildDuplicateOps,
  buildMoveOps,
  buildRemoveOps,
  buildReplaceSourceOps,
  buildSplitOps,
  buildTransitionOps,
  buildTrimOps,
  computeStartTrimInMs,
} from '../model/ops-builders.js';
import {
  budgetVisibleClipsByTrack,
  computeVisibleFrameRange,
  computeVisibleTracks,
  selectVisibleClips,
} from '../model/visible-range.js';
import {
  computeVisibleClipSlice,
  samplePeakColumns,
  sourceTimeMsAtClipPx,
  spriteTileIndexForColumn,
  spriteTileIndexForTimeMs,
  spriteTileRect,
  type SpriteSheetMeta,
} from '../model/derive-math.js';

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);

function makeTrack(id: string, kind: Track['kind'], order: number, locked = false): Track {
  return { id, kind, name: id, order, muted: false, locked, gainDb: 0 };
}

function makeMediaClip(
  id: string,
  track: string,
  start: number,
  dur: number,
  overrides: Partial<MediaClip> = {},
): MediaClip {
  return {
    id,
    type: 'media',
    track,
    start,
    dur,
    mediaKind: 'video',
    src: { hash: HASH_A, ext: 'mp4', durationMs: 15_000, w: 1920, h: 1080 },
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

function makeTimeline(clips: Clip[], tracks?: Track[]): Timeline {
  return {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: tracks ?? [
      makeTrack('v1', 'video', 0),
      makeTrack('v2', 'video', 1),
      makeTrack('m1', 'music', 2),
      makeTrack('v_lock', 'video', 3, true),
    ],
    clips,
  };
}

describe('ops-builders atomic batches per gesture', () => {
  it('builds single-op move, cross-track compatible move, and refuses incompatible or locked target tracks', () => {
    const tl = makeTimeline([makeMediaClip('c1', 'v1', 30, 60)]);
    expect(buildMoveOps({ timeline: tl, clipId: 'c1', targetStart: 90 })).toEqual([
      { op: 'move', id: 'c1', start: 90 },
    ]);
    expect(buildMoveOps({ timeline: tl, clipId: 'c1', targetStart: 45, targetTrackId: 'v2' })).toEqual([
      { op: 'move', id: 'c1', start: 45, track: 'v2' },
    ]);
    expect(buildMoveOps({ timeline: tl, clipId: 'c1', targetStart: 45, targetTrackId: 'm1' })).toEqual([]);
    expect(buildMoveOps({ timeline: tl, clipId: 'c1', targetStart: 45, targetTrackId: 'v_lock' })).toEqual([]);
  });

  it('builds ripple move shifting later clips on the same track in one batch', () => {
    const tl = makeTimeline([
      makeMediaClip('c1', 'v1', 30, 60),
      makeMediaClip('c2', 'v1', 90, 60),
      makeMediaClip('c3', 'v1', 180, 45),
    ]);
    const ops = buildMoveOps({ timeline: tl, clipId: 'c1', targetStart: 60, ripple: true });
    expect(ops).toEqual([
      { op: 'move', id: 'c3', start: 210 },
      { op: 'move', id: 'c2', start: 120 },
      { op: 'move', id: 'c1', start: 60 },
    ]);
  });

  it('builds start/end trim ops, computes exact inMs advancement with speed, and shifts later clips on ripple end-trim', () => {
    const c1 = makeMediaClip('c1', 'v1', 30, 90, { inMs: 1000, speed: 1.5 });
    const c2 = makeMediaClip('c2', 'v1', 120, 60);
    const tl = makeTimeline([c1, c2]);

    // Trimming start +30f at 30fps (1000ms timeline) at 1.5x speed advances inMs by 1500ms -> 2500ms
    expect(computeStartTrimInMs(c1, 60, 30)).toBe(2500);
    expect(buildTrimOps({ timeline: tl, clipId: 'c1', edge: 'start', targetFrame: 60 })).toEqual([
      { op: 'trim', id: 'c1', edge: 'start', to: 60 },
    ]);

    // Clamps start trim so inMs never goes negative (1000ms / 1.5x = 666.6ms = 20f max left extension -> min start 10)
    expect(buildTrimOps({ timeline: tl, clipId: 'c1', edge: 'start', targetFrame: 0 })).toEqual([
      { op: 'trim', id: 'c1', edge: 'start', to: 10 },
    ]);

    // End trim with ripple shifts c2 by the same +30f delta in one atomic batch
    expect(buildTrimOps({ timeline: tl, clipId: 'c1', edge: 'end', targetFrame: 150, ripple: true })).toEqual([
      { op: 'move', id: 'c2', start: 150 },
      { op: 'trim', id: 'c1', edge: 'end', to: 150 },
    ]);

    // Start trim with ripple trims start to 50, re-anchors c1 at 30, and shifts c2 by -20f so cut stays gapless
    expect(buildTrimOps({ timeline: tl, clipId: 'c1', edge: 'start', targetFrame: 50, ripple: true })).toEqual([
      { op: 'trim', id: 'c1', edge: 'start', to: 50 },
      { op: 'move', id: 'c1', start: 30 },
      { op: 'move', id: 'c2', start: 100 },
    ]);
  });

  it('splits selected clips or all ready, unlocked clips spanning the playhead when selection is empty', () => {
    const tl = makeTimeline([
      makeMediaClip('c1', 'v1', 0, 90),
      makeMediaClip('c2', 'v2', 30, 90),
      makeMediaClip('c_lock', 'v_lock', 0, 90),
      { ...makeMediaClip('c_pending', 'v2', 0, 90), pending: 'gen_pending' },
      { ...makeMediaClip('c_failed', 'v2', 0, 90), failed: true },
    ]);
    expect(buildSplitOps({ timeline: tl, playheadFrame: 45, selection: new Set(['c2']) })).toEqual([
      { op: 'split', id: 'c2', at: 45 },
    ]);
    expect(buildSplitOps({ timeline: tl, playheadFrame: 45, selection: new Set() })).toEqual([
      { op: 'split', id: 'c1', at: 45 },
      { op: 'split', id: 'c2', at: 45 },
    ]);
    expect(buildSplitOps({ timeline: tl, playheadFrame: 90, selection: new Set(['c1']) })).toEqual([]);
    expect(buildSplitOps({ timeline: tl, playheadFrame: 45, selection: new Set(['c_pending', 'c_failed']) })).toEqual([]);
  });

  it('isolates or removes only the selected range and skips cuts on clip boundaries', () => {
    const timeline = makeTimeline([makeMediaClip('c1', 'v1', 30, 90), makeMediaClip('locked', 'v_lock', 30, 90)]);
    const range = { clipId: 'c1', start: 42, end: 78 };
    const cuts = [
      { op: 'split', id: 'c1', at: 78 },
      { op: 'split', id: 'c1', at: 42, right_id: 'selected' },
    ];
    expect(buildClipRangeOps(timeline, range, 'split', 'selected', false)).toEqual(cuts);
    expect(buildClipRangeOps(timeline, range, 'remove', 'selected', true)).toEqual([...cuts, { op: 'remove', id: 'selected', ripple: true }]);
    expect(buildClipRangeOps(timeline, { ...range, start: 30 }, 'remove', 'selected', false)).toEqual([cuts[0], { op: 'remove', id: 'c1' }]);
    expect(buildClipRangeOps(timeline, { ...range, start: 30, end: 120 }, 'split', 'selected', false)).toEqual([]);
    expect(buildClipRangeOps(timeline, { ...range, end: 42 }, 'remove', 'selected', true)).toEqual([]);
    expect(buildClipRangeOps(timeline, { ...range, clipId: 'locked' }, 'remove', 'selected', true)).toEqual([]);
  });

  it('builds remove, ripple remove, duplicate, transition macro, and replace_source ops', () => {
    const c1 = makeMediaClip('c1', 'v1', 0, 90);
    const c2 = makeMediaClip('c2', 'v1', 90, 90);
    const c3 = makeMediaClip('c3', 'v1', 180, 60);
    const tl = makeTimeline([c1, c2, c3]);

    expect(buildRemoveOps({ timeline: tl, clipIds: ['c1', 'c2'], ripple: true })).toEqual([
      { op: 'remove', id: 'c2', ripple: true },
      { op: 'remove', id: 'c1', ripple: true },
    ]);
    expect(buildRemoveOps({ timeline: tl, clipIds: ['c2'], ripple: false })).toEqual([
      { op: 'remove', id: 'c2' },
    ]);

    expect(buildDuplicateOps({ timeline: tl, clipIds: ['c3'] })).toEqual([
      { op: 'duplicate', id: 'c3', start: 240 },
    ]);
    expect(buildDuplicateOps({ timeline: tl, clipIds: ['c1'], ripple: true })).toEqual([
      { op: 'move', id: 'c3', start: 270 },
      { op: 'move', id: 'c2', start: 180 },
      { op: 'duplicate', id: 'c1', start: 90 },
    ]);

    // Transition macro: moves c2 earlier by 12f (and c3 when ripple:true) + sets c2.transition in 1 batch
    expect(buildTransitionOps({ timeline: tl, clipId: 'c2', ripple: true })).toEqual([
      { op: 'move', id: 'c2', start: 78 },
      { op: 'move', id: 'c3', start: 168 },
      { op: 'set', id: 'c2', patch: { transition: { kind: 'dissolve', frames: 12 } } },
    ]);

    expect(
      buildReplaceSourceOps({
        timeline: tl,
        clipId: 'c2',
        src: { hash: HASH_B, ext: 'mp4', durationMs: 8000 },
      }),
    ).toEqual([
      {
        op: 'replace_source',
        id: 'c2',
        src: { hash: HASH_B, ext: 'mp4', durationMs: 8000 },
        keepTrim: true,
      },
    ]);
  });
});

describe('visible-range and sprite/peaks index math', () => {
  it('computes visible frame range with 1s margin, track virtualization, and <= 60 clip budget', () => {
    const range = computeVisibleFrameRange(200, 600, 2, 30, 1);
    expect(range).toEqual({ startFrame: 70, endFrame: 430 });

    const tracks = Array.from({ length: 12 }, (_, i) => makeTrack(`t${i}`, i === 0 ? 'video' : 'music', i));
    const visTracks = computeVisibleTracks(tracks, 80, 90);
    expect(visTracks.totalHeightPx).toBe(VIDEO_TRACK_ROW_HEIGHT + 11 * TRACK_ROW_HEIGHT);
    expect(visTracks.items.length).toBeLessThan(tracks.length);

    const manyClips = Array.from({ length: 500 }, (_, i) => makeMediaClip(`c${i}`, 't0', i * 2, 2));
    expect(selectVisibleClips(manyClips, { startFrame: 0, endFrame: 20 }).length).toBe(10);
    const byTrack = new Map<string, readonly Clip[]>([['t0', manyClips]]);
    const budgeted = budgetVisibleClipsByTrack([tracks[0]!], byTrack, { startFrame: 0, endFrame: 800 }, new Set(['c450']));
    const rendered = budgeted.get('t0')!;
    expect(rendered.length).toBeLessThanOrEqual(60);
  });

  it('maps clip columns accurately to sprite tiles (inMs + i * stepMs * speed) and 20ms audio peak bins', () => {
    const meta: SpriteSheetMeta = { count: 10, tileW: 160, tileH: 90, stepMs: 1000 };
    // inMs = 2000, stepMs = 1000, speed = 2 -> col 0 => 2000ms (tile 2), col 1 => 4000ms (tile 4), col 99 => clamped tile 9
    expect(spriteTileIndexForColumn(0, 1000, 2000, 2, meta)).toBe(2);
    expect(spriteTileIndexForColumn(1, 1000, 2000, 2, meta)).toBe(4);
    expect(spriteTileIndexForTimeMs(99_000, meta)).toBe(9);
    expect(spriteTileRect(4, meta)).toEqual({ sx: 640, sy: 0, sw: 160, sh: 90 });

    expect(sourceTimeMsAtClipPx(60, 500, 2, 30, 2)).toBe(2500);
    expect(computeVisibleClipSlice(100, 2000, 300, 500, 0)).toEqual({ offsetPx: 200, widthPx: 500 });

    // 100ms of audio = 5 bins of 20ms each: [10, 50, 200, 80, 30]
    // At 30fps, 3 px/frame => 90 px/s => 3 px covers 33.3ms (~1.67 bins)
    const peaks = new Uint8Array([10, 50, 200, 80, 30]);
    const cols = samplePeakColumns(peaks, {
      widthPx: 3,
      offsetPx: 0,
      inMs: 20,
      speed: 1,
      fps: 30,
      pxPerFrame: 1.5, // 45 px/s -> 1px = 22.2ms -> col 0: [20, 42.2]ms (bins 1..2 => max(50,200)=200)
    });
    expect(cols).toHaveLength(3);
    expect(cols[0]).toBe(200);
  });
});
