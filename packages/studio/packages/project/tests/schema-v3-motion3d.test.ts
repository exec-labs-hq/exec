import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { MotionClip, Timeline } from 'exec-video/model';
import {
  applyTimelineState, readProject, readTimeline,
  timelineReferencedHashes, timelineReferencedSources, writeProject,
} from '../src';
import { parseManifest, timelineRecordUsesMotion3D } from '../src/schema';
import { fixture } from './fixture';

const HTML_HASH = '1'.repeat(40);
const MOTION3D_HASH = 'a'.repeat(40);
const GLB_HASH = 'b'.repeat(40);

function makeHtmlClip(): MotionClip {
  return {
    id: 'clp_html', track: 'trk_motion_2d', type: 'motion', name: 'Title Card 2D',
    start: 0, dur: 60, blockId: 'title-kinetic',
    source: { hash: HTML_HASH, ext: 'html', bytes: 512 },
    revision: 1,
    params: { headline: 'Ship fast' },
    paramDefs: [{ key: 'headline', type: 'text', label: 'Headline', default: 'Hello' }],
    assets: {}, scope: 'overlay',
  };
}

function makeMotion3DClip(): MotionClip {
  return {
    id: 'clp_motion3d', track: 'trk_motion_3d', type: 'motion', name: 'Device Orbit 3D',
    start: 15, dur: 90, blockId: null,
    source: { hash: MOTION3D_HASH, ext: 'motion3d', bytes: 2048 },
    revision: 3,
    params: { accentColor: '#38bdf8', spinSpeed: 1.5, showGrid: true },
    paramDefs: [
      { key: 'accentColor', type: 'color', label: 'Accent Color', default: '#ffffff' },
      { key: 'spinSpeed', type: 'number', label: 'Spin Speed', default: 1, min: 0.1, max: 4 },
      { key: 'showGrid', type: 'bool', label: 'Show Grid', default: false },
    ],
    assets: { device: { hash: GLB_HASH, ext: 'glb', bytes: 1024 } },
    scope: 'full',
    inMs: 250,
    sourceDurationMs: 4000,
    sourceGroupId: 'grp_device_orbit',
    beats: [
      { id: 'beat_reveal', label: 'Reveal', startMs: 0, durationMs: 1200 },
      { id: 'beat_orbit', label: 'Hero Orbit', startMs: 1200, durationMs: 2800 },
    ],
  };
}

function makeTimeline(clips: MotionClip[]): Timeline {
  return {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_motion_2d', kind: 'motion', name: 'Motion 2D', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_motion_3d', kind: 'motion', name: 'Motion 3D', order: 1, muted: false, locked: false, gainDb: 0 },
    ],
    clips,
  };
}

test('2D-only HTML motion timeline serializes canvas.json with schema: 1', async () => {
  const f = await fixture();
  try {
    const timeline2D = makeTimeline([makeHtmlClip()]);
    expect(timelineRecordUsesMotion3D(timeline2D)).toBe(false);
    f.project.doc.transact(() => applyTimelineState(f.project.doc, timeline2D));
    await writeProject(f.dir, f.project);

    const rawManifest = JSON.parse(await readFile(join(f.dir, 'canvas.json'), 'utf8')) as Record<string, unknown>;
    expect(rawManifest.schema).toBe(1);
    expect('presentation' in rawManifest).toBe(false);

    const reopened = await readProject(f.dir);
    try {
      expect(reopened.project.meta.get('schema')).toBe(1);
      expect(reopened.legacyManifest).toBe(false);
      const roundTripped = readTimeline(reopened.project.doc);
      expect(roundTripped).toEqual(timeline2D);
      expect(timelineReferencedSources(roundTripped)).toEqual([{ hash: HTML_HASH, ext: 'html', bytes: 512 }]);
    } finally {
      reopened.project.doc.destroy();
    }
  } finally {
    await f.cleanup();
  }
});

test('adding a .motion3d clip upgrades canvas.json to schema: 3, round-trips metadata, and retains .motion3d + .glb sources', async () => {
  const f = await fixture();
  try {
    const htmlClip = makeHtmlClip();
    const clip3D = makeMotion3DClip();
    const timeline3D = makeTimeline([htmlClip, clip3D]);
    expect(timelineRecordUsesMotion3D(timeline3D)).toBe(true);
    f.project.doc.transact(() => applyTimelineState(f.project.doc, timeline3D));
    await writeProject(f.dir, f.project);

    const rawManifest = JSON.parse(await readFile(join(f.dir, 'canvas.json'), 'utf8')) as Record<string, unknown>;
    expect(rawManifest.schema).toBe(3);
    expect('presentation' in rawManifest).toBe(false);

    const reopened = await readProject(f.dir);
    try {
      expect(reopened.project.meta.get('schema')).toBe(3);
      expect(reopened.legacyManifest).toBe(false);
      const roundTripped = readTimeline(reopened.project.doc);
      expect(roundTripped).toEqual(timeline3D);

      const saved3D = roundTripped.clips.find((c): c is MotionClip => c.id === 'clp_motion3d');
      expect(saved3D).toMatchObject({
        source: { hash: MOTION3D_HASH, ext: 'motion3d', bytes: 2048 },
        assets: { device: { hash: GLB_HASH, ext: 'glb', bytes: 1024 } },
        params: { accentColor: '#38bdf8', spinSpeed: 1.5, showGrid: true },
        paramDefs: clip3D.paramDefs,
        inMs: 250,
        sourceDurationMs: 4000,
        sourceGroupId: 'grp_device_orbit',
        beats: clip3D.beats,
      });

      expect(timelineReferencedSources(roundTripped)).toEqual([
        { hash: HTML_HASH, ext: 'html', bytes: 512 },
        { hash: MOTION3D_HASH, ext: 'motion3d', bytes: 2048 },
        { hash: GLB_HASH, ext: 'glb', bytes: 1024 },
      ]);
      expect(timelineReferencedHashes(roundTripped)).toEqual(new Set([HTML_HASH, MOTION3D_HASH, GLB_HASH]));
    } finally {
      reopened.project.doc.destroy();
    }
  } finally {
    await f.cleanup();
  }
});

test('removing all .motion3d clips downgrades canvas.json cleanly back to schema: 1', async () => {
  const f = await fixture();
  try {
    const htmlClip = makeHtmlClip();
    f.project.doc.transact(() => applyTimelineState(f.project.doc, makeTimeline([htmlClip, makeMotion3DClip()])));
    await writeProject(f.dir, f.project);

    const openedV3 = await readProject(f.dir);
    try {
      expect(openedV3.project.meta.get('schema')).toBe(3);
      openedV3.project.doc.transact(() => applyTimelineState(openedV3.project.doc, makeTimeline([htmlClip])));
      await writeProject(f.dir, openedV3.project);

      const rawManifest = JSON.parse(await readFile(join(f.dir, 'canvas.json'), 'utf8')) as Record<string, unknown>;
      expect(rawManifest.schema).toBe(1);

      const reopenedV1 = await readProject(f.dir);
      try {
        expect(reopenedV1.project.meta.get('schema')).toBe(1);
        expect(timelineReferencedSources(readTimeline(reopenedV1.project.doc))).toEqual([
          { hash: HTML_HASH, ext: 'html', bytes: 512 },
        ]);
      } finally {
        reopenedV1.project.doc.destroy();
      }
    } finally {
      openedV3.project.doc.destroy();
    }
  } finally {
    await f.cleanup();
  }
});

test('parseManifest and readProject reject unknown schema: 4 and invalid schema: 3 sketch presentation', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    const manifestPath = join(f.dir, 'canvas.json');
    const baseManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;

    expect(() => parseManifest(JSON.stringify({ ...baseManifest, schema: 4 }))).toThrow();
    expect(() => parseManifest(JSON.stringify({ ...baseManifest, schema: 0 }))).toThrow();
    expect(() => parseManifest(JSON.stringify({ ...baseManifest, schema: 3, presentation: 'sketch' }))).toThrow(
      'Invalid project presentation',
    );

    await writeFile(manifestPath, JSON.stringify({ ...baseManifest, schema: 4 }));
    await expect(readProject(f.dir)).rejects.toThrow();

    await writeFile(manifestPath, JSON.stringify({ ...baseManifest, schema: 3, presentation: 'sketch' }));
    await expect(readProject(f.dir)).rejects.toThrow('Invalid project presentation');
  } finally {
    await f.cleanup();
  }
});
