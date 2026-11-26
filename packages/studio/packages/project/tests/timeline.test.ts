import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createDefaultNode, deserializeInstanceOverrideState, type NodeType, type SceneNode } from '@exec-studio/scene-graph';
import { createProjectDoc, projectDocFrom } from '@exec-studio/sync';
import { encodeNodeForYjs } from '@exec-studio/sync/codec';
import { claimRoot, markTreeFormat, writeOrderKey, writePage, writeParentEntry, writeRootEntries } from '@exec-studio/sync/tree/fields';
import * as Y from 'yjs';
import {
  applyTimelineState,
  decodeCanonical,
  ensureTimeline,
  hasTimeline,
  readProject,
  readTimeline,
  writeProject,
} from '../src';
import { MANIFEST_FILE, MAX_LOG_BYTES, MAX_MANIFEST_BYTES, readText } from '../src/files';
import { jsonRecord, parseManifest } from '../src/schema';
import { fixture } from './fixture';

const HASH_V = '1'.repeat(40);
const HASH_M = '2'.repeat(40);

/**
 * Legacy no-timeline reader fixture mirroring pre-SL05 `readProject`: loads only
 * `canvas.json` manifest fields (without reading `timeline`) and `pages/*.jsonl`,
 * mutates a canvas node, and re-saves through `writeProject`.
 */
async function legacyNoTimelineReadAndResave(dir: string): Promise<void> {
  const manifestText = await readText(dir, MANIFEST_FILE, MAX_MANIFEST_BYTES);
  const manifest = parseManifest(manifestText!);
  const project = createProjectDoc(manifest);
  try {
    project.doc.transact(() => {
      const root = createDefaultNode(() => manifest.root, 'FRAME', { name: 'Document', width: 0, height: 0 });
      const rootMap = new Y.Map<unknown>(Object.entries(encodeNodeForYjs(root)));
      project.nodes.set(root.id, rootMap);
      writeRootEntries(rootMap);
      claimRoot(project.meta, root.id);
      markTreeFormat(project.meta);
      project.pages.insert(0, manifest.pages.map((p) => p.id));
      project.settings.clear();
      for (const [k, val] of Object.entries(decodeCanonical(manifest.settings) as object)) {
        project.settings.set(k, val);
      }
      for (const media of manifest.media) {
        project.media.set(media.hash, new Y.Map(Object.entries(media).filter(([, v]) => v !== undefined)));
      }
    });
    for (const [index, page] of manifest.pages.entries()) {
      const text = (await readText(dir, page.file, MAX_LOG_BYTES))!;
      const lines = text.split('\n').filter((l) => l.trim());
      project.doc.transact(() => {
        for (const [lineIdx, line] of lines.entries()) {
          const rec = jsonRecord(line);
          if (lineIdx === 0) rec.order = String(index).padStart(6, '0');
          const id = String(rec.id);
          const type = (rec.t === 'page' ? 'CANVAS' : rec.type) as NodeType;
          const { t: _t, parent, order, background, ...props } = decodeCanonical(rec) as Record<string, unknown>;
          if (props.instanceOverrides !== undefined) {
            props.instanceOverrides = deserializeInstanceOverrideState(props.instanceOverrides);
          }
          const node = createDefaultNode(() => id, type, { ...props, id, type } as Partial<SceneNode>);
          if (background !== undefined) node.source.fig.rawNodeFields.backgroundColor = background;
          const map = new Y.Map<unknown>(Object.entries(encodeNodeForYjs(node)));
          project.nodes.set(id, map);
          writeParentEntry(map, rec.t === 'page' ? manifest.root : String(parent), 0);
          writeOrderKey(map, String(order ?? 'a0'));
          writePage(map, page.id);
        }
      });
    }
    expect(project.doc.share.has('timeline')).toBe(false);
    project.doc.transact(() => {
      project.nodes.get('12:1')!.set('name', 'Edited By Legacy Reader');
    });
    await writeProject(dir, project);
  } finally {
    project.doc.destroy();
  }
}

test('absent timeline root map adds zero bytes in Yjs and on disk', async () => {
  const f = await fixture();
  try {
    const rawDoc = new Y.Doc();
    try {
      expect(f.project.doc.share.has('timeline')).toBe(false);
      expect(hasTimeline(f.project.doc)).toBe(false);
      const beforeBytes = Y.encodeStateAsUpdate(f.project.doc).byteLength;
      const readEmpty = readTimeline(f.project.doc);
      expect(readEmpty).toEqual({
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [],
        clips: [],
      });
      // Reading an absent timeline must not instantiate or add any bytes to Y.Doc
      expect(f.project.doc.share.has('timeline')).toBe(false);
      expect(Y.encodeStateAsUpdate(f.project.doc).byteLength).toBe(beforeBytes);
      expect(Y.encodeStateAsUpdate(rawDoc).byteLength).toBe(2);

      await writeProject(f.dir, f.project);
      const manifestRaw = JSON.parse(await readFile(join(f.dir, 'canvas.json'), 'utf8'));
      expect('timeline' in manifestRaw).toBe(false);
    } finally {
      rawDoc.destroy();
    }
  } finally {
    await f.cleanup();
  }
});

test('old documents without timeline load cleanly and stay timeline-free', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    const loaded = await readProject(f.dir);
    try {
      expect(loaded.project.doc.share.has('timeline')).toBe(false);
      expect(hasTimeline(loaded.project.doc)).toBe(false);
      expect(readTimeline(loaded.project.doc).tracks).toEqual([]);
    } finally {
      loaded.project.doc.destroy();
    }
  } finally {
    await f.cleanup();
  }
});

test('project saved with timeline keeps timeline bytes when re-saved by legacy no-timeline reader', async () => {
  const f = await fixture();
  try {
    const sampleTimeline = {
      settings: { width: 1080, height: 1920, fps: 60 as const },
      tracks: [
        { id: 'trk_1', kind: 'video' as const, name: 'Main', order: 0, muted: false, locked: false, gainDb: 0 },
        { id: 'trk_2', kind: 'motion' as const, name: 'Overlay', order: 1, muted: false, locked: false, gainDb: 0 },
      ],
      clips: [
        {
          id: 'clp_v1',
          track: 'trk_1',
          type: 'media' as const,
          mediaKind: 'video' as const,
          start: 0,
          dur: 120,
          src: { hash: HASH_V, ext: 'mp4', durationMs: 4000, w: 1080, h: 1920 },
          inMs: 250,
          speed: 1,
          gain: 0.8,
          fadeInF: 6,
          fadeOutF: 12,
          fit: 'cover' as const,
          muteSource: false,
        },
        {
          id: 'clp_m1',
          track: 'trk_2',
          type: 'motion' as const,
          start: 15,
          dur: 90,
          blockId: 'title-kinetic',
          source: { hash: HASH_M, ext: 'html' },
          revision: 2,
          params: { headline: 'Ship fast' },
          paramDefs: [{ key: 'headline', type: 'text' as const, label: 'Headline', default: 'Hi' }],
          assets: {},
          scope: 'overlay' as const,
        },
      ],
    };
    f.project.doc.transact(() => applyTimelineState(f.project.doc, sampleTimeline));
    await writeProject(f.dir, f.project);

    await legacyNoTimelineReadAndResave(f.dir);

    const reopened = await readProject(f.dir);
    try {
      expect(reopened.project.nodes.get('12:1')?.get('name')).toBe('Edited By Legacy Reader');
      expect(hasTimeline(reopened.project.doc)).toBe(true);
      expect(readTimeline(reopened.project.doc)).toEqual(sampleTimeline);
    } finally {
      reopened.project.doc.destroy();
    }
  } finally {
    await f.cleanup();
  }
});

test('concurrent scalar field edits on the same clip and track merge cleanly in Yjs', () => {
  const docA = projectDocFrom(new Y.Doc());
  const docB = projectDocFrom(new Y.Doc());
  try {
    docA.doc.transact(() => {
      ensureTimeline(docA.doc);
      applyTimelineState(docA.doc, {
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [{ id: 't1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 }],
        clips: [
          {
            id: 'c1',
            track: 't1',
            type: 'media',
            mediaKind: 'image',
            start: 0,
            dur: 90,
            src: { hash: HASH_V, ext: 'png', w: 800, h: 600 },
            inMs: 0,
            speed: 1,
            gain: 1,
            fadeInF: 0,
            fadeOutF: 0,
            fit: 'cover',
            muteSource: false,
          },
        ],
      });
    });
    Y.applyUpdate(docB.doc, Y.encodeStateAsUpdate(docA.doc));

    // Client A edits gain + track muted; Client B concurrently edits fadeInF + stillMotion + track gainDb
    const stateA = readTimeline(docA.doc);
    (stateA.clips[0] as Extract<(typeof stateA.clips)[number], { type: 'media' }>).gain = 0.5;
    stateA.tracks[0]!.muted = true;
    docA.doc.transact(() => applyTimelineState(docA.doc, stateA));

    const stateB = readTimeline(docB.doc);
    const clipB = stateB.clips[0] as Extract<(typeof stateB.clips)[number], { type: 'media' }>;
    clipB.fadeInF = 15;
    clipB.stillMotion = 'zoom-in';
    stateB.tracks[0]!.gainDb = -12;
    docB.doc.transact(() => applyTimelineState(docB.doc, stateB));

    const deltaA = Y.encodeStateAsUpdate(docA.doc);
    const deltaB = Y.encodeStateAsUpdate(docB.doc);
    Y.applyUpdate(docA.doc, deltaB);
    Y.applyUpdate(docB.doc, deltaA);

    const merged = readTimeline(docA.doc);
    expect(merged).toEqual(readTimeline(docB.doc));
    expect(merged.tracks[0]).toMatchObject({ muted: true, gainDb: -12 });
    expect(merged.clips[0]).toMatchObject({ gain: 0.5, fadeInF: 15, stillMotion: 'zoom-in' });
  } finally {
    docA.doc.destroy();
    docB.doc.destroy();
  }
});
