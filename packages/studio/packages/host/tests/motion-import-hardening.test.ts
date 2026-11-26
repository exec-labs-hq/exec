import { chmod, mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { importHyperframesProject, inspectMotionImport, prepareMotionImport } from '../src/ops/motion-import';
import { importMotionFont, importMotionMedia, StaleImportSourceError } from '../src/ops/motion-import-media';
import { packLanes } from '../src/ops/motion-import-plan';
import { HostRuntime } from '../src';

const folders: string[] = [];
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXVQAAAAASUVORK5CYII=', 'base64');
const scene = (id: string) => `<!doctype html><html><body><div data-composition-id="${id}" data-width="640" data-height="360" data-duration="2" data-fps="30"><h1 id="h">${id}</h1></div>
<script>const tl=gsap.timeline({paused:true});tl.to('#h',{opacity:1,duration:2},0);window.__timelines['${id}']=tl;</script></body></html>`;
const mount = (src: string, id = src, start = 0, dur = 2) => `<div class="clip" id="${id}" data-composition-src="scenes/${src}.html" data-start="${start}" data-duration="${dur}"></div>`;
const wrapper = (clips: string, style = '') => `<!doctype html><html><head><style>${style}</style></head><body><div data-composition-id="demo" data-width="640" data-height="360" data-fps="30" data-duration="2">${clips}</div></body></html>`;

async function fixture(clips: string, ids: string[], style = '') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'exec-motion-hard-')));
  folders.push(root);
  const sourceDirectory = join(root, 'source'), workspace = join(root, 'workspace');
  await Promise.all([mkdir(join(sourceDirectory, 'scenes'), { recursive: true }), mkdir(workspace)]);
  await writeFile(join(sourceDirectory, 'index.html'), wrapper(clips, style));
  for (const id of ids) await writeFile(join(sourceDirectory, 'scenes', `${id}.html`), scene(id));
  return { root, sourceDirectory, workspace };
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map(async (r) => { await chmod(join(r, 'media'), 0o755).catch(() => undefined); await rm(r, { recursive: true, force: true }); }));
});

it('binds the import folder to the picked device and inode', async () => {
  const { sourceDirectory } = await fixture(mount('a'), ['a']);
  const s = await stat(sourceDirectory, { bigint: true });
  const good = { device: String(s.dev), inode: String(s.ino) };
  expect((await inspectMotionImport({ sourceDirectory, importSourceIdentity: good })).kind).toBe('plan');
  const bad = await inspectMotionImport({ sourceDirectory, importSourceIdentity: { ...good, inode: String(s.ino + 1n) } });
  expect(bad).toMatchObject({ kind: 'error', reason: 'invalid' });
});

it('rejects a source file whose bytes differ from the reviewed hash', async () => {
  const { root, sourceDirectory } = await fixture(mount('a'), ['a']);
  await writeFile(join(sourceDirectory, 'f.woff2'), (() => { const b = Buffer.alloc(64, 1); b.write('wOF2', 0, 'ascii'); b.writeUInt32BE(64, 8); return b; })());
  await writeFile(join(sourceDirectory, 'p.png'), PIXEL);
  const session = { dir: root, requestDeadline: Infinity } as never;
  await expect(importMotionFont(session, sourceDirectory, 'f.woff2', () => undefined, 'deadbeef')).rejects.toBeInstanceOf(StaleImportSourceError);
  await expect(importMotionMedia(session, sourceDirectory, 'p.png', 'image', () => undefined, 'deadbeef')).rejects.toBeInstanceOf(StaleImportSourceError);
});

it('closes the source descriptor when the destination cannot be opened', async () => {
  const { root, sourceDirectory } = await fixture(mount('a'), ['a']);
  await writeFile(join(sourceDirectory, 'p.png'), PIXEL);
  const hash = (await import('node:crypto')).createHash('sha1').update(PIXEL).digest('hex');
  await mkdir(join(root, 'media', hash.slice(0, 2)), { recursive: true });
  await chmod(join(root, 'media', hash.slice(0, 2)), 0o500);
  const fds = () => readdirSync('/dev/fd').length;
  const before = fds();
  const session = { dir: root, requestDeadline: Infinity } as never;
  await expect(importMotionMedia(session, sourceDirectory, 'p.png', 'image')).rejects.toBeTruthy();
  await chmod(join(root, 'media', hash.slice(0, 2)), 0o755);
  expect(fds()).toBe(before);
});

it('handles collapsed ranges, source groups and lane packing', async () => {
  const { root, sourceDirectory, workspace } = await fixture(
    `${mount('a')}${mount('b', 'b', 0, 2)}${mount('a', 'again', 1, 1)}${mount('a', 'tiny', 0.01, 0.001)}`,
    ['a', 'b'], '[data-composition-id="demo"]{background:#112233}',
  );
  const plan = await inspectMotionImport({ sourceDirectory });
  expect(plan).toMatchObject({ kind: 'plan', plan: { placements: expect.any(Array) } });
  if (plan.kind !== 'plan') throw new Error('plan');
  expect(plan.plan.placements).toHaveLength(3);
  expect(plan.plan.warnings.map((w) => w.code)).toContain('collapsed_placement');
  const { projectDir } = await importHyperframesProject({ sourceDirectory, workspace, title: 'Hard' });
  const runtime = new HostRuntime({ emit: () => undefined });
  try {
    const { projectId } = await runtime.dispatch('project.open', {
      projectDir, wiringDir: await mkdtemp(join(root, 'w-')), blobDir: await mkdtemp(join(root, 'b-')), clientId: 't', actor: 'person:t',
    }) as { projectId: string };
    const tl = await runtime.dispatch('timeline.read', { projectId }) as { settings: { background?: string }; clips: Array<{ sourceGroupId?: string; sourcePath?: string }> };
    const groups = new Map(tl.clips.map((c) => [c.sourcePath, c.sourceGroupId]));
    expect(groups.get('scenes/a.html')).toMatch(/^grp_/);
    expect(groups.get('scenes/a.html')).not.toBe(groups.get('scenes/b.html'));
    expect(tl.clips.filter((c) => c.sourceGroupId === groups.get('scenes/a.html'))).toHaveLength(2);
  } finally { await runtime.shutdown(); }
  const many = packLanes(Array.from({ length: 33 }, () => ({ trackIndex: 0 })), () => ({ startF: 0, durF: 5 }));
  expect(many).toHaveLength(33);
});

it('closes the rendered fallback to non-regular entries and finds a real MP4', async () => {
  const { root, sourceDirectory } = await fixture(mount('a'), ['a']);
  const mp4 = Buffer.alloc(2048); mp4.write('ftypisom', 4, 'ascii');
  await mkdir(join(sourceDirectory, 'renders'));
  await writeFile(join(root, 'outside.mp4'), mp4);
  await symlink(join(root, 'outside.mp4'), join(sourceDirectory, 'renders', 'a.mp4'));
  const linked = await inspectMotionImport({ sourceDirectory });
  expect(linked.kind === 'plan' && linked.plan.renderedFallback).toBeFalsy();
  await writeFile(join(sourceDirectory, 'renders', 'b.mp4'), mp4);
  expect(await inspectMotionImport({ sourceDirectory })).toMatchObject({ kind: 'plan', plan: { renderedFallback: { relativePath: 'renders/b.mp4' } } });
});

it('persists the imported background on reopen', async () => {
  const { root, sourceDirectory, workspace } = await fixture(mount('a'), ['a'], '[data-composition-id="demo"]{background:#112233}');
  const { projectDir } = await importHyperframesProject({ sourceDirectory, workspace, title: 'Bg' });
  const runtime = new HostRuntime({ emit: () => undefined });
  try {
    const { projectId } = await runtime.dispatch('project.open', {
      projectDir, wiringDir: await mkdtemp(join(root, 'w-')), blobDir: await mkdtemp(join(root, 'b-')), clientId: 't', actor: 'person:t',
    }) as { projectId: string };
    const tl = await runtime.dispatch('timeline.read', { projectId }) as { settings: { background?: string } };
    expect(tl.settings.background).toBe('#112233');
  } finally { await runtime.shutdown(); }
});

it('reports a 33-lane project at inspection, not at write', async () => {
  const clips = Array.from({ length: 33 }, (_, i) => mount('a', `m${i}`)).join('');
  const { sourceDirectory, root } = await fixture(clips, ['a']);
  const result = await inspectMotionImport({ sourceDirectory });
  expect(result).toMatchObject({ kind: 'error', reason: 'unsupported', message: expect.stringContaining('33 tracks') });
  const stageDirectory = await mkdtemp(join(root, 'stage-'));
  expect(await prepareMotionImport({ sourceDirectory, stageDirectory }, Infinity)).toMatchObject({ kind: 'error', reason: 'unsupported' });
});

it('does not replace an existing empty directory when publishing from the CLI', async () => {
  const { sourceDirectory, workspace } = await fixture(mount('a'), ['a']);
  await mkdir(join(workspace, 'editor', 'keep'), { recursive: true });
  const { projectDir } = await importHyperframesProject({ sourceDirectory, workspace, title: 'keep' });
  expect(projectDir).not.toBe(join(workspace, 'editor', 'keep'));
  expect(await readdir(join(workspace, 'editor', 'keep'))).toEqual([]);
});
