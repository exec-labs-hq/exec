import { readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createProjectGraph } from '@exec-studio/sync';
import * as Y from 'yjs';
import { canonicalJSON, decodeCanonical, mediaRelativePath, readProject, slugFromTitle, uniqueSlug, writeProject } from '../src';
import { fixture } from './fixture';

test('canonical JSON rounds numbers, sorts keys and preserves bytes recursively', () => {
  const bytes = new Uint8Array([0, 128, 255]);
  const text = canonicalJSON({ z: -0.0000001, b: bytes, a: 1.234567 });
  expect(text).toBe('{"a":1.2346,"b":{"$studioBytes":"AID/"},"z":0}');
  expect(decodeCanonical(JSON.parse(text))).toEqual({ a: 1.2346, b: bytes, z: 0 });
  expect(() => canonicalJSON({ bad: Infinity })).toThrow();
  expect(() => decodeCanonical({ $studioBytes: '??' })).toThrow();
});

test('golden page bytes elide defaults and save-load-save is byte-identical', async () => {
  const f = await fixture();
  try {
    const first = await writeProject(f.dir, f.project);
    expect(first.changedPaths).toEqual(['pages/001-screens.jsonl', 'canvas.json']);
    const page = await readFile(join(f.dir, 'pages/001-screens.jsonl'), 'utf8');
    expect(page).toBe('{"height":0,"id":"0:1","name":"Screens","t":"page","width":0}\n' +
      '{"id":"12:1","name":"Card 1","order":"000001","parent":"0:1","t":"node","type":"RECTANGLE"}\n');
    const before = await stat(join(f.dir, 'canvas.json'));
    const loaded = await readProject(f.dir);
    try {
      const saved = await writeProject(f.dir, loaded.project);
      expect(saved.changedPaths).toEqual([]);
      expect(saved.fileHashes).toEqual(first.fileHashes);
      expect((await stat(join(f.dir, 'canvas.json'))).mtimeMs).toBe(before.mtimeMs);
      expect(createProjectGraph(loaded.project).getNode('12:1')?.name).toBe('Card 1');
    } finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('binary geometry, variables and media survive reload', async () => {
  const f = await fixture();
  try {
    f.project.nodes.get('12:1')!.set('fillGeometry', [{ windingRule: 'NONZERO', commandsBlob: new Uint8Array([2, 3, 4]) }]);
    const graph = createProjectGraph(f.project);
    const collection = graph.createCollection('Palette');
    const variable = graph.createVariable('Accent', 'COLOR', collection.id, { r: 0.1, g: 0.2, b: 0.3, a: 1 });
    f.project.collections.set(collection.id, new Y.Map(Object.entries(collection)));
    f.project.variables.set(variable.id, new Y.Map(Object.entries(variable)));
    const hash = 'a'.repeat(40);
    f.project.media.set(hash, new Y.Map(Object.entries({ hash, ext: 'png', mime: 'image/png',
      bytes: 32, width: 16, height: 16, source: 'generated' })));
    await writeProject(f.dir, f.project);
    const loaded = await readProject(f.dir);
    try {
      expect(createProjectGraph(loaded.project).getNode('12:1')!.fillGeometry[0].commandsBlob).toEqual(new Uint8Array([2, 3, 4]));
      expect(loaded.project.variables.toJSON()).toEqual(f.project.variables.toJSON());
      expect(loaded.project.collections.toJSON()).toEqual(f.project.collections.toJSON());
      expect(loaded.project.media.toJSON()).toEqual(f.project.media.toJSON());
      expect((await writeProject(f.dir, loaded.project)).changedPaths).toEqual([]);
    } finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('page rename removes only the previously indexed file', async () => {
  const f = await fixture();
  try {
    expect((await writeProject(f.dir, f.project)).titleChanged).toBe(true);
    await writeFile(join(f.dir, 'pages/notes.txt'), 'keep');
    f.project.nodes.get('0:1')!.set('name', 'Final Screens');
    const saved = await writeProject(f.dir, f.project);
    expect(saved.titleChanged).toBe(false);
    expect(saved.changedPaths).toContain('pages/001-screens.jsonl');
    await expect(stat(join(f.dir, 'pages/001-screens.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(f.dir, 'pages/notes.txt'), 'utf8')).toBe('keep');
    const loaded = await readProject(f.dir);
    try { expect(loaded.project.nodes.get('0:1')!.get('name')).toBe('Final Screens'); }
    finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('conflicted pages stay indexed and saves preserve their original bytes', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    const conflict = '<<<<<<< ours\n{bad\n=======\nother\n>>>>>>> theirs\n';
    await writeFile(join(f.dir, 'pages/001-screens.jsonl'), conflict);
    const loaded = await readProject(f.dir);
    try {
      expect(loaded.conflicts).toEqual([{ pageId: '0:1', file: 'pages/001-screens.jsonl' }]);
      expect(createProjectGraph(loaded.project).getNode('0:1')!.childIds).toEqual([]);
      loaded.project.meta.set('title', 'Renamed canvas');
      expect((await writeProject(f.dir, loaded.project)).titleChanged).toBe(true);
      expect(await readFile(join(f.dir, 'pages/001-screens.jsonl'), 'utf8')).toBe(conflict);
    } finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('explicit keep-mine replaces only the authorized conflicted page', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    const file = join(f.dir, 'pages/001-screens.jsonl');
    await writeFile(file, '<<<<<<< ours\nconflict\n=======\nother\n>>>>>>> theirs\n');
    await writeProject(f.dir, f.project, { overwriteConflictPages: ['another-page'] });
    expect(await readFile(file, 'utf8')).toContain('<<<<<<< ours');
    await writeProject(f.dir, f.project, { overwriteConflictPages: ['0:1'] });
    expect(await readFile(file, 'utf8')).not.toContain('<<<<<<< ours');
    const loaded = await readProject(f.dir);
    try {
      expect(loaded.conflicts).toEqual([]);
      expect(createProjectGraph(loaded.project).getNode('12:1')?.name).toBe('Card 1');
    } finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('malformed ordinary JSON and symlinked project files fail closed', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    await writeFile(join(f.dir, 'pages/001-screens.jsonl'), '{oops\n');
    await expect(readProject(f.dir)).rejects.toThrow();
    await symlink(join(f.dir, 'canvas.json'), join(f.dir, 'pages/001-linked.jsonl'));
    const manifest = JSON.parse(await readFile(join(f.dir, 'canvas.json'), 'utf8'));
    manifest.pages[0].file = 'pages/001-linked.jsonl';
    await writeFile(join(f.dir, 'canvas.json'), JSON.stringify(manifest));
    await expect(readProject(f.dir)).rejects.toThrow('ordinary files');
  } finally { await f.cleanup(); }
});

test('slug and media paths cannot escape their canonical locations', () => {
  expect(slugFromTitle('Héllo / World!')).toBe('hello-world');
  expect(uniqueSlug('Hello', ['hello', 'hello-2'])).toBe('hello-3');
  expect(slugFromTitle('🖼')).toBe('canvas');
  expect(mediaRelativePath('a'.repeat(40), 'png')).toBe(`media/aa/${'a'.repeat(40)}.png`);
  expect(() => mediaRelativePath('../escape', 'png')).toThrow();
});
