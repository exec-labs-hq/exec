import { describe, expect, it, vi } from 'vitest';
import type { Timeline } from 'exec-video/model';
import { edgeScrollStep, timelineContentWidthPx } from '../model/extent.js';
import { buildMoveToNewTrackOps, canAddTrackFor } from '../model/move-to-new-track.js';
import { createEdgeAutoScroll } from '../runtime/edge-autoscroll.js';

const base = { durationF: 300, fps: 30 as const, pxPerFrame: 2, viewportPx: 800 };

describe('timelineContentWidthPx', () => {
  it('leaves trailing room after the film and never falls below the viewport', () => {
    expect(timelineContentWidthPx(base)).toBe(Math.ceil(300 * 1.2 * 2 + 96) > 800 ? Math.ceil(300 * 1.2 * 2 + 96) : 800);
    expect(timelineContentWidthPx({ ...base, durationF: 0, viewportPx: 2000 })).toBe(2000);
  });
  it('has a floor of ten seconds for an empty or short film', () => {
    expect(timelineContentWidthPx({ ...base, durationF: 0, viewportPx: 100 })).toBe(30 * 10 * 2 + 96);
  });
  it('grows past the film while a clip is dragged beyond its end', () => {
    expect(timelineContentWidthPx({ ...base, dragEndFrame: 2000 })).toBe(2000 * 2 + 240);
  });
});

describe('edgeScrollStep', () => {
  it('is still in the middle, and speeds up toward either edge', () => {
    expect(edgeScrollStep(500, 100, 900)).toBe(0);
    const near = edgeScrollStep(880, 100, 900);
    const at = edgeScrollStep(900, 100, 900);
    expect(near).toBeGreaterThan(0);
    expect(at).toBeGreaterThan(near);
    expect(edgeScrollStep(105, 100, 900)).toBeLessThan(0);
  });
  it('never scrolls in a box too small to have a middle', () => {
    expect(edgeScrollStep(10, 0, 100)).toBe(0);
  });
});

const timeline = (kinds: string[]): Timeline => ({
  settings: { width: 1920, height: 1080, fps: 30 },
  tracks: kinds.map((kind, order) => ({ id: `t${order}`, kind, name: kind, order, muted: false, locked: false, gainDb: 0 })),
  clips: [{ id: 'c1', type: 'motion', track: 't0', start: 0, dur: 30, blockId: 'title-kinetic' }],
} as unknown as Timeline);

describe('moving a clip to a new track', () => {
  it('adds a track of the clip kind and moves the clip onto it', () => {
    const ops = buildMoveToNewTrackOps({ timeline: timeline(['motion']), clipId: 'c1', targetStart: 12.4 });
    expect(ops).toEqual([{ op: 'track_add', id: 't_motion_2', kind: 'motion' }, { op: 'move', id: 'c1', start: 12, track: 't_motion_2' }]);
  });
  it('does nothing at the track limit or for a locked track', () => {
    const full = timeline(Array.from({ length: 32 }, () => 'motion'));
    expect(canAddTrackFor(full, full.clips[0]!)).toBe(false);
    expect(buildMoveToNewTrackOps({ timeline: full, clipId: 'c1', targetStart: 0 })).toEqual([]);
    const locked = timeline(['motion']);
    locked.tracks[0] = { ...locked.tracks[0]!, locked: true };
    expect(buildMoveToNewTrackOps({ timeline: locked, clipId: 'c1', targetStart: 0 })).toEqual([]);
  });
});

describe('createEdgeAutoScroll', () => {
  it('scrolls the box each frame while the pointer is near an edge, reports it, and stops', () => {
    const frames: Array<() => void> = [];
    const win = { requestAnimationFrame: (cb: () => void) => frames.push(cb), cancelAnimationFrame: vi.fn() } as unknown as Window;
    const el = { scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 0, right: 1000, top: 0, bottom: 400 }) } as unknown as HTMLElement;
    const onScrolled = vi.fn();
    const auto = createEdgeAutoScroll(win, () => el, onScrolled);
    auto.update(990, 200);
    frames.shift()!();
    expect(el.scrollLeft).toBeGreaterThan(0);
    expect(onScrolled).toHaveBeenCalledOnce();
    expect(frames).toHaveLength(1);
    auto.update(500, 200);
    frames.shift()!();
    expect(frames).toHaveLength(0);
    auto.stop();
  });
});
