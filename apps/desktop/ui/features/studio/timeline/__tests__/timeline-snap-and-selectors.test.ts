import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createProjectDoc } from '@exec-studio/sync';
import type { Clip, MediaClip } from 'exec-video/model';
import { snapClipMove, snapFrame } from '../model/snap.js';
import { selectClipsByTrack, selectTimelineSnapshot } from '../model/timeline-selectors.js';

const HASH_A = 'a'.repeat(40);

function makeClip(id: string, start: number, dur: number, transitionFrames?: number): MediaClip {
  return {
    id,
    type: 'media',
    track: 'v1',
    start,
    dur,
    mediaKind: 'video',
    src: { hash: HASH_A, ext: 'mp4', durationMs: 10_000 },
    inMs: 0,
    speed: 1,
    gain: 1,
    fadeInF: 0,
    fadeOutF: 0,
    fit: 'cover',
    muteSource: false,
    ...(transitionFrames ? { transition: { kind: 'dissolve', frames: transitionFrames } } : {}),
  };
}

describe('snap candidates, threshold, and toggle', () => {
  const clips: Clip[] = [
    makeClip('c1', 30, 60),
    makeClip('c2', 120, 60, 12), // start 120, transition end 132, clip end 180
  ];

  it('snaps to origin, playhead, clip edges, transition edges, and markers within 8px threshold', () => {
    // At pxPerFrame = 2, 8px threshold = 4 frames
    const baseOpts = {
      enabled: true,
      pxPerFrame: 2,
      playheadFrame: 200,
      clips,
      markers: [250],
    };

    expect(snapFrame(3, baseOpts)).toEqual({
      frame: 0,
      snapped: true,
      guide: { frame: 0, kind: 'origin' },
    });

    expect(snapFrame(197, baseOpts)).toEqual({
      frame: 200,
      snapped: true,
      guide: { frame: 200, kind: 'playhead' },
    });

    expect(snapFrame(92, baseOpts)).toEqual({
      frame: 90,
      snapped: true,
      guide: { frame: 90, kind: 'clip-end', clipId: 'c1' },
    });

    expect(snapFrame(134, baseOpts)).toEqual({
      frame: 132,
      snapped: true,
      guide: { frame: 132, kind: 'transition', clipId: 'c2' },
    });

    expect(snapFrame(247, baseOpts)).toEqual({
      frame: 250,
      snapped: true,
      guide: { frame: 250, kind: 'marker' },
    });

    // Outside 8px (5 frames * 2px = 10px > 8px): no snap
    expect(snapFrame(195, baseOpts)).toEqual({
      frame: 195,
      snapped: false,
      guide: null,
    });
  });

  it('respects snap toggle disabled and excludes dragged clip from snapping to itself', () => {
    const disabled = snapFrame(199, {
      enabled: false,
      pxPerFrame: 2,
      playheadFrame: 200,
      clips,
    });
    expect(disabled).toEqual({ frame: 199, snapped: false, guide: null });

    const selfExcluded = snapFrame(31, {
      enabled: true,
      pxPerFrame: 2,
      playheadFrame: 500,
      clips,
      excludeClipIds: new Set(['c1']),
    });
    expect(selfExcluded).toEqual({ frame: 31, snapped: false, guide: null });

    // snapClipMove snaps trailing edge (start 148 + dur 50 = 198 -> snaps to playhead 200 => start 150)
    const moveRes = snapClipMove(148, 50, {
      enabled: true,
      pxPerFrame: 2,
      playheadFrame: 200,
      clips: [],
    });
    expect(moveRes).toEqual({
      frame: 150,
      snapped: true,
      guide: { frame: 200, kind: 'playhead' },
    });
  });
});

describe('timeline-selectors referential equality', () => {
  it('retains imported motion timing, source identity, beats and background in the live snapshot', () => {
    const project = createProjectDoc({ id: 'cp_11111111-1111-1111-1111-111111111111', title: 'Motion import' });
    try {
      const timeline = project.doc.getMap('timeline');
      const settings = new Y.Map<unknown>([['background', '#254060']]);
      const beat = { id: 'beat-1', label: 'Intro', startMs: 300, durationMs: 500 };
      timeline.set('settings', settings);
      timeline.set('clips', new Y.Map([
        ['scene', new Y.Map<unknown>([
          ['type', 'motion'], ['track', 'motion'], ['start', 7], ['dur', 24], ['inMs', 250.5],
          ['sourceDurationMs', 2000], ['sourcePath', 'scene.html'], ['sourceGroupId', 'grp_scene'],
          ['beats', JSON.stringify([beat])],
        ])],
      ]));
      const before = selectTimelineSnapshot(project, null);
      expect(before.settings.background).toBe('#254060');
      expect(before.clips).toMatchObject([{
        inMs: 250.5, sourceDurationMs: 2000, sourcePath: 'scene.html', sourceGroupId: 'grp_scene', beats: [beat],
      }]);
      settings.delete('background');
      const after = selectTimelineSnapshot(project, before);
      expect(after.settings.background).toBeUndefined();
      expect(after.clips).toBe(before.clips);
    } finally {
      project.doc.destroy();
    }
  });

  it('preserves Track, Clip, and per-track array references across unrelated Yjs edits', () => {
    const project = createProjectDoc({ id: 'cp_11111111-1111-1111-1111-111111111111', title: 'Ref eq' });
    try {
      project.doc.transact(() => {
        const tl = project.doc.getMap('timeline');
        tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
        const order = new Y.Array<string>();
        order.insert(0, ['v1', 'v2']);
        tl.set('trackOrder', order);
        const tracks = new Y.Map<Y.Map<unknown>>();
        tracks.set('v1', new Y.Map<unknown>([['kind', 'video'], ['name', 'V1'], ['muted', false], ['locked', false], ['gainDb', 0]]));
        tracks.set('v2', new Y.Map<unknown>([['kind', 'video'], ['name', 'V2'], ['muted', false], ['locked', false], ['gainDb', 0]]));
        tl.set('tracks', tracks);
        const clips = new Y.Map<Y.Map<unknown>>();
        clips.set('c1', new Y.Map<unknown>([['type', 'media'], ['track', 'v1'], ['start', 0], ['dur', 60], ['mediaKind', 'video'], ['src', JSON.stringify({ hash: HASH_A, ext: 'mp4' })]]));
        clips.set('c2', new Y.Map<unknown>([['type', 'media'], ['track', 'v2'], ['start', 0], ['dur', 60], ['mediaKind', 'video'], ['src', JSON.stringify({ hash: HASH_A, ext: 'mp4' })]]));
        tl.set('clips', clips);
      });

      const snap1 = selectTimelineSnapshot(project, null);
      const byTrack1 = selectClipsByTrack(snap1.clips, null);

      // Unrelated canvas node edit: entire Timeline snapshot is ===
      project.doc.transact(() => {
        project.nodes.set('node_1', new Y.Map<unknown>([['type', 'RECT']]));
      });
      const snap2 = selectTimelineSnapshot(project, snap1);
      expect(snap2).toBe(snap1);

      // Edit clip c2 on v2: v1 track, c1 clip, settings, and v1's clip bucket keep === identity!
      project.doc.transact(() => {
        const clips = project.doc.getMap('timeline').get('clips') as Y.Map<Y.Map<unknown>>;
        clips.get('c2')!.set('start', 30);
      });
      const snap3 = selectTimelineSnapshot(project, snap2);
      expect(snap3).not.toBe(snap2);
      expect(snap3.settings).toBe(snap2.settings);
      expect(snap3.tracks).toBe(snap2.tracks);
      expect(snap3.tracks[0]).toBe(snap2.tracks[0]);
      expect(snap3.clips.find((c) => c.id === 'c1')).toBe(snap2.clips.find((c) => c.id === 'c1'));

      const byTrack3 = selectClipsByTrack(snap3.clips, byTrack1);
      expect(byTrack3.get('v1')).toBe(byTrack1.get('v1'));
      expect(byTrack3.get('v2')).not.toBe(byTrack1.get('v2'));
    } finally {
      project.doc.destroy();
    }
  });
});
