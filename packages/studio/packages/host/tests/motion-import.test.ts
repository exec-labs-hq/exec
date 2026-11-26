import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MotionClip, Timeline } from 'exec-video/model';
import { afterEach, expect, it } from 'vitest';
import { HostRuntime } from '../src';
import { importHyperframesProject, type MotionImportPlan } from '../src/ops/motion-import';

const folders: string[] = [];
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXVQAAAAASUVORK5CYII=', 'base64');
const VARIABLES = JSON.stringify([
  { id: 'title', type: 'string', default: 'First draft' },
  { id: 'accent', type: 'color', default: '#3129ff' },
]);
const COMPOSITION = `<!doctype html><html data-composition-variables='${VARIABLES}'>
<head><style>
  #stage { position: absolute; inset: 0; }
  #title { position: absolute; inset: 100px 40px; font: 28px system-ui; }
</style></head><body>
  <div id="stage" data-composition-id="product-demo" data-width="640" data-height="360" data-duration="2" data-fps="30">
    <h1 id="title" data-var-text="title" data-var-color="accent">First draft</h1>
    <img src="assets/product.png" width="32" height="32" alt="Product">
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.from('#title', { opacity: 0, y: 20, duration: .4 }, 0);
    window.__timelines['product-demo'] = tl;
  </script>
</body></html>`;
const MOUNT = '<div class="clip" data-composition-id="product-demo" data-composition-src="scenes/product.html" data-start="0" data-duration="2"></div>';

function makeWoff2(size = 64): Buffer {
  const buf = Buffer.alloc(Math.max(48, size), 0x42);
  buf.write('wOF2', 0, 'ascii');
  buf.writeUInt32BE(buf.length, 8);
  return buf;
}

function makeWav(sec: number, rate = 8000): Buffer {
  const data = Math.max(1, Math.round(sec * rate)) * 2;
  const buf = Buffer.alloc(44 + data);
  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(36 + data, 4); buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii'); buf.writeUInt32LE(data, 40);
  return buf;
}

function makeValidMp4(size = 2048): Buffer {
  const buf = Buffer.alloc(size, 0);
  buf.writeUInt32BE(20, 0);
  buf.write('ftypisom', 4, 'ascii');
  return buf;
}

function wrapper(clips: string, duration = 2, attrs = '') {
  return `<!doctype html><html${attrs}><body>
    <div data-composition-id="demo" data-width="640" data-height="360" data-fps="30" data-duration="${duration}">${clips}</div>
  </body></html>`;
}

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'exec-motion-import-')));
  folders.push(root);
  const sourceDirectory = join(root, 'source');
  const workspace = join(root, 'workspace');
  await Promise.all([
    mkdir(join(sourceDirectory, 'assets'), { recursive: true }),
    mkdir(join(sourceDirectory, 'scenes'), { recursive: true }),
    mkdir(workspace),
  ]);
  await writeFile(join(sourceDirectory, 'assets', 'product.png'), PIXEL);
  return { root, sourceDirectory, workspace };
}

async function withReopened<T>(root: string, projectDir: string, use: (runtime: HostRuntime, projectId: string) => Promise<T>) {
  const wiringDir = await mkdtemp(join(root, 'wiring-'));
  const blobDir = await mkdtemp(join(root, 'blobs-'));
  const runtime = new HostRuntime({ emit: () => undefined });
  try {
    const { projectId } = await runtime.dispatch('project.open', {
      projectDir, wiringDir, blobDir, clientId: 'test', actor: 'person:test',
    }) as { projectId: string };
    return await use(runtime, projectId);
  } finally {
    await runtime.shutdown();
  }
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it('imports a HyperFrames scene and saves an editable control and media for reopen', async () => {
  const { root, sourceDirectory, workspace } = await fixture();
  await writeFile(join(sourceDirectory, 'index.html'), wrapper(MOUNT));
  await writeFile(join(sourceDirectory, 'scenes', 'product.html'), COMPOSITION);
  const { projectDir, clipId } = await importHyperframesProject({ sourceDirectory, workspace, title: 'Product demo' });
  expect(await readFile(join(projectDir, 'source/hyperframes/scenes/product.html'), 'utf8')).toBe(COMPOSITION);
  await withReopened(root, projectDir, async (runtime, projectId) => {
    const timeline = await runtime.dispatch('timeline.read', { projectId }) as { durationF: number; clips: MotionClip[] };
    expect(timeline.durationF).toBe(60);
    const [clip] = timeline.clips;
    expect(clip?.id).toBe(clipId);
    expect(clip?.params).toMatchObject({ title: 'First draft', accent: '#3129ff' });
    expect(clip?.assets.image_product).toEqual(expect.objectContaining({ ext: 'png' }));
    const edit = await runtime.dispatch('timeline.edit', {
      projectId, actor: 'person:test', clientId: 'test',
      ops: [
        { op: 'set', id: clipId, patch: { params: { title: 'After reopen' } } },
        { op: 'trim', id: clipId, edge: 'end', to: 54 },
      ],
    });
    expect(edit).toMatchObject({ applied: 2 });
  });
  await withReopened(root, projectDir, async (runtime, projectId) => {
    const capture = await runtime.dispatch('timeline.compile_capture', { projectId, clipId }) as {
      html: string; staticFindings: Array<{ level: string }>; durationF: number;
    };
    expect(capture.staticFindings.filter((f) => f.level === 'error')).toEqual([]);
    expect(capture.durationF).toBe(54);
    expect(capture.html).toContain('After reopen');
    expect(capture.html).toContain('data-exec-slot="image_product"');
  });
});

it('imports a multi-composition project with repeated scene, playback-start, overlapping tracks, managed font, and soundtrack', async () => {
  const { root, sourceDirectory } = await fixture();
  const stageDirectory = await mkdtemp(join(root, 'multi-stage-'));
  await writeFile(join(sourceDirectory, 'assets', 'brand.woff2'), makeWoff2(4096));
  await writeFile(join(sourceDirectory, 'assets', 'bed.wav'), makeWav(6));
  const sceneDoc = (id: string, dur: number, useFont = false) => `<!doctype html>
  <html data-composition-variables='${JSON.stringify([{ id: 'headline', type: 'string', default: id }, { id: 'accent', type: 'color', default: '#2255ff' }])}'>
  <head><style>${useFont ? '@font-face{font-family:"Brand";src:url("assets/brand.woff2") format("woff2");}' : ''}#h{color:var(--p-accent,#fff);}</style></head>
  <body><div id="r" data-composition-id="${id}" data-width="640" data-height="360" data-fps="30" data-duration="${dur}">
    <h1 id="h" data-var-text="headline">${id}</h1></div>
    <script>const tl=gsap.timeline({paused:true});tl.to('#h',{opacity:1,duration:${dur}},0);window.__timelines['${id}']=tl;</script>
  </body></html>`;
  await Promise.all([
    writeFile(join(sourceDirectory, 'scenes', 'intro.html'), sceneDoc('intro', 2, true)),
    writeFile(join(sourceDirectory, 'scenes', 'card.html'), sceneDoc('card', 4, true)),
    writeFile(join(sourceDirectory, 'scenes', 'badge.html'), sceneDoc('badge', 3)),
    writeFile(join(sourceDirectory, 'index.html'), wrapper(`
      <div class="clip" id="s1" data-composition-src="scenes/intro.html" data-start="0" data-duration="2" data-track-index="0"></div>
      <div class="clip" id="s2a" data-composition-src="scenes/card.html" data-start="2" data-duration="2" data-track-index="0" data-variable-values='{"headline":"Card Part A"}'></div>
      <div class="clip" id="s2b" data-composition-src="scenes/card.html" data-start="4" data-duration="2" data-playback-start="1.5" data-track-index="0" data-variable-values='{"headline":"Card Part B"}'></div>
      <div class="clip" id="ov" data-composition-src="scenes/badge.html" data-start="1" data-duration="3" data-track-index="1"></div>
      <audio src="assets/bed.wav" data-start="0" data-duration="6" data-volume="0.6"></audio>
    `, 6)),
  ]);
  const runtime = new HostRuntime({ emit: () => undefined });
  try {
    const inspected = await runtime.dispatch('editor.inspectMotionImport', { sourceDirectory }) as { kind: string; plan: MotionImportPlan };
    expect(inspected.kind).toBe('plan');
    expect(inspected.plan.placements).toHaveLength(4);
    expect(inspected.plan.soundtracks).toHaveLength(1);
    const prepared = await runtime.dispatch('editor.prepareMotionImport', {
      sourceDirectory, stageDirectory, expectedSnapshotHash: inspected.plan.snapshotHash,
    }) as { kind: string; projectId: string; snapshotHash: string };
    expect(prepared).toMatchObject({ kind: 'project', snapshotHash: inspected.plan.snapshotHash });
    const projectDir = join(stageDirectory, 'project');
    expect(await readFile(join(projectDir, 'source/hyperframes/scenes/card.html'), 'utf8')).toContain('card');
    await withReopened(root, projectDir, async (rt, projectId) => {
      const tl = await rt.dispatch('timeline.read', { projectId }) as Timeline;
      expect(tl.tracks.filter((t) => t.kind === 'motion')).toHaveLength(2);
      expect(tl.tracks.filter((t) => t.kind === 'music')).toHaveLength(1);
      const motionClips = tl.clips.filter((c): c is MotionClip => c.type === 'motion');
      const s2a = motionClips.find((c) => c.id === 's2a')!;
      const s2b = motionClips.find((c) => c.id === 's2b')!;
      expect(s2a.source.hash).toBe(s2b.source.hash);
      expect(s2a.inMs).toBeUndefined();
      expect(s2b.inMs).toBe(1500);
      expect(s2b.sourceDurationMs).toBe(4000);
      expect(s2a.params.headline).toBe('Card Part A');
      expect(s2b.params.headline).toBe('Card Part B');
      expect(Object.values(s2a.assets).filter((a) => a.ext === 'woff2')).toHaveLength(1);
    });
  } finally {
    await runtime.shutdown();
  }
});

it('handles Glean-shaped split placements, root overlay, 15 beats, unbound var, rendered fallback, stale snapshot, cycles, and missing assets', async () => {
  const { root, sourceDirectory } = await fixture();
  const stageDirectory = await mkdtemp(join(root, 'glean-stage-'));
  await mkdir(join(sourceDirectory, 'renders'), { recursive: true });
  await writeFile(join(sourceDirectory, 'renders', '00-failed.mp4'), Buffer.alloc(128));
  await writeFile(join(sourceDirectory, 'renders', 'final.mp4'), makeValidMp4(4096));
  const vars = [
    { id: 'v1', type: 'string', default: 'One' }, { id: 'v2', type: 'string', default: 'Two' },
    { id: 'v3', type: 'string', default: 'Three' }, { id: 'v4', type: 'string', default: 'Four' },
    { id: 'v5', type: 'color', default: '#112233' }, { id: 'unusedVar', type: 'string', default: 'Orphan' },
  ];
  const beatsHtml = Array.from({ length: 15 }, (_, i) =>
    `<div id="beat-${i + 1}" class="clip" data-start="${i * 4}" data-duration="4">Beat ${i + 1}</div>`,
  ).join('');
  await writeFile(join(sourceDirectory, 'scenes', 'glean.html'), `<!doctype html>
  <html data-composition-variables='${JSON.stringify(vars)}'><head><style>#r{color:var(--p-v5,#000);}</style></head>
  <body><div id="r" data-composition-id="glean" data-width="1280" data-height="720" data-fps="30" data-duration="61">
    <span data-var-text="v1">1</span><span data-var-text="v2">2</span><span data-var-text="v3">3</span><span data-var-text="v4">4</span>${beatsHtml}
  </div><script>const tl=gsap.timeline({paused:true});tl.to('#r',{opacity:1,duration:61},0);window.__timelines['glean']=tl;</script></body></html>`);
  const indexHtml = `<!doctype html><html><head><style>.watermark{position:absolute;right:20px;bottom:20px;}</style></head><body>
    <div data-composition-id="glean-root" data-width="1280" data-height="720" data-fps="30" data-duration="61">
      <div class="clip" id="part-1" data-composition-src="scenes/glean.html" data-start="0" data-duration="3.913" data-track-index="0"></div>
      <div class="clip" id="part-2" data-composition-src="scenes/glean.html" data-start="3.913" data-duration="57.087" data-playback-start="3.913" data-track-index="0"></div>
      <div id="logo-overlay" class="watermark" data-start="0" data-duration="61" data-track-index="1">Glean</div>
    </div></body></html>`;
  await writeFile(join(sourceDirectory, 'index.html'), indexHtml);

  const runtime = new HostRuntime({ emit: () => undefined });
  try {
    const inspected = await runtime.dispatch('editor.inspectMotionImport', { sourceDirectory }) as { kind: string; plan: MotionImportPlan };
    expect(inspected.kind).toBe('plan');
    expect(inspected.plan.placements).toHaveLength(3);
    expect(inspected.plan.beatsCount).toBe(15);
    expect(inspected.plan.controls).toHaveLength(5);
    expect(inspected.plan.unboundControls).toEqual([expect.objectContaining({ key: 'unusedVar' })]);
    expect(inspected.plan.renderedFallback).toEqual({ relativePath: 'renders/final.mp4' });

    // Mutating a file invalidates expectedSnapshotHash -> stale_source
    await writeFile(join(sourceDirectory, 'index.html'), `${indexHtml}\n<!-- changed -->`);
    const stale = await runtime.dispatch('editor.prepareMotionImport', {
      sourceDirectory, stageDirectory, expectedSnapshotHash: inspected.plan.snapshotHash,
    });
    expect(stale).toMatchObject({ kind: 'error', reason: 'stale_source' });

    // Missing asset -> missing_asset + renderedFallback preserved
    await writeFile(join(sourceDirectory, 'index.html'), wrapper('<div class="clip" data-composition-src="scenes/missing.html" data-start="0" data-duration="2"></div>'));
    expect(await runtime.dispatch('editor.inspectMotionImport', { sourceDirectory })).toMatchObject({
      kind: 'error', reason: 'missing_asset', relativePath: 'scenes/missing.html', renderedFallback: { relativePath: 'renders/final.mp4' },
    });

    // Cycle -> cycle
    await writeFile(join(sourceDirectory, 'index.html'), wrapper('<div class="clip" data-composition-src="index.html" data-start="0" data-duration="2"></div>'));
    expect(await runtime.dispatch('editor.inspectMotionImport', { sourceDirectory })).toMatchObject({ kind: 'error', reason: 'cycle' });
  } finally {
    await runtime.shutdown();
  }
});

it('fails unsafe asset references without leaving a partial project and opens motion guides', async () => {
  const { root, sourceDirectory, workspace } = await fixture();
  await writeFile(join(root, 'outside.png'), PIXEL);
  await symlink(join(root, 'outside.png'), join(sourceDirectory, 'assets', 'outside.png'));
  await writeFile(join(sourceDirectory, 'index.html'), COMPOSITION.replace('product.png', 'outside.png'));
  await expect(importHyperframesProject({ sourceDirectory, workspace })).rejects.toThrow('unsafe');
  await expect(readdir(join(workspace, 'editor'))).rejects.toMatchObject({ code: 'ENOENT' });

  const guideDir = await mkdtemp(join(root, 'guide-src-'));
  const stageDirectory = await mkdtemp(join(root, 'guide-stage-'));
  await Promise.all([
    writeFile(join(guideDir, 'motion.md'), '# Product motion\n\nKeep the prompt in view.'),
    writeFile(join(guideDir, 'manifest.json'), JSON.stringify({
      schema: 'motion-package-v1', purpose: 'style-guidance', canvas: { width: 640, height: 360 }, durationSeconds: 2, assets: [],
    })),
    writeFile(join(guideDir, 'timeline.json'), JSON.stringify({
      narrativeStages: [{ start: 0, end: 2, label: 'Show the prompt', status: 'inferred' }],
    })),
  ]);
  const runtime = new HostRuntime({ emit: () => undefined });
  try {
    expect(await runtime.dispatch('editor.inspectMotionImport', { sourceDirectory: guideDir })).toMatchObject({
      kind: 'guide', guide: { markdown: expect.stringContaining('Product motion'), stages: [{ label: 'Show the prompt' }] },
    });
    expect(await runtime.dispatch('editor.prepareMotionImport', { sourceDirectory: guideDir, stageDirectory })).toMatchObject({
      kind: 'guide', guide: { markdown: expect.stringContaining('Product motion') },
    });
    expect(await readdir(stageDirectory)).toEqual([]);
  } finally {
    await runtime.shutdown();
  }
});
