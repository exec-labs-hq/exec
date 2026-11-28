import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { MotionClip, Timeline } from 'exec-video/model';
import { applyTimelineState, readProject, writeProject } from '../src';
import { fixture } from './fixture';

const clip3D: MotionClip = {
  id: 'clp_3d', track: 'trk_3d', type: 'motion', name: 'Orbit', start: 0, dur: 60, blockId: null,
  source: { hash: 'a'.repeat(40), ext: 'motion3d', bytes: 128 }, revision: 1, params: {}, paramDefs: [], assets: {}, scope: 'full',
};
const timeline3D: Timeline = {
  settings: { width: 1280, height: 720, fps: 30 },
  tracks: [{ id: 'trk_3d', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 }],
  clips: [clip3D],
};

async function sketchManifest(dir: string, extra: Record<string, unknown> = {}) {
  const path = join(dir, 'canvas.json');
  const base = JSON.parse(await readFile(path, 'utf8')) as { pages: unknown[] };
  await writeFile(path, JSON.stringify({ ...base, schema: 2, presentation: 'sketch', pages: base.pages.slice(0, 1), ...extra }));
  return path;
}

test('legacy schema: 2 sketch manifests load with legacyManifest: true and schema: 1 in memory until checkpoint', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    const path = await sketchManifest(f.dir);
    const opened = await readProject(f.dir);
    try {
      expect(opened.legacyManifest).toBe(true);
      expect(opened.project.meta.get('schema')).toBe(1);
      await writeProject(f.dir, opened.project);
    } finally { opened.project.doc.destroy(); }
    const saved = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    expect(saved.schema).toBe(1);
    expect(saved).not.toHaveProperty('presentation');
  } finally { await f.cleanup(); }
});

test('a sketch manifest that carries a 3D clip is rejected on read', async () => {
  const f = await fixture();
  try {
    f.project.doc.transact(() => applyTimelineState(f.project.doc, timeline3D));
    await writeProject(f.dir, f.project);
    await sketchManifest(f.dir);
    await expect(readProject(f.dir)).rejects.toThrow('Sketch projects cannot contain 3D scenes');
  } finally { await f.cleanup(); }
});

test('removing the last 3D clip drops a schema: 3 project back to schema: 1', async () => {
  const f = await fixture();
  try {
    f.project.doc.transact(() => applyTimelineState(f.project.doc, timeline3D));
    await writeProject(f.dir, f.project);
    f.project.doc.transact(() => applyTimelineState(f.project.doc, { ...timeline3D, clips: [] }));
    await writeProject(f.dir, f.project);
    expect(JSON.parse(await readFile(join(f.dir, 'canvas.json'), 'utf8')).schema).toBe(1);
  } finally { await f.cleanup(); }
});
