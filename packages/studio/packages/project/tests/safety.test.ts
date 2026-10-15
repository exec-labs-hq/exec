import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { readProject, writeProject } from '../src';
import { fixture, add } from './fixture';

test('page rename preserves an unindexed destination file', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    const reserved = join(f.dir, 'pages/001-final-screens.jsonl');
    await writeFile(reserved, 'User-owned notes\n');
    f.project.nodes.get('0:1')!.set('name', 'Final Screens');
    await writeProject(f.dir, f.project);
    expect(await readFile(reserved, 'utf8')).toBe('User-owned notes\n');
    const loaded = await readProject(f.dir);
    try { expect(loaded.project.nodes.get('0:1')!.get('name')).toBe('Final Screens'); }
    finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('reordering equally named pages uses fresh files instead of the other page ownership', async () => {
  const f = await fixture();
  try {
    add(f.project, '0:2', 'CANVAS', '0:0', { name: 'Screens', width: 0, height: 0 });
    f.project.pages.insert(1, ['0:2']);
    await writeProject(f.dir, f.project);
    f.project.pages.delete(0, 2); f.project.pages.insert(0, ['0:2', '0:1']);
    await writeProject(f.dir, f.project);
    const manifest = JSON.parse(await readFile(join(f.dir, 'canvas.json'), 'utf8'));
    expect(manifest.pages[0].file).not.toBe('pages/001-screens.jsonl');
    expect(manifest.pages[1].file).not.toBe('pages/002-screens.jsonl');
    const loaded = await readProject(f.dir);
    try { expect(loaded.project.pages.toArray()).toEqual(['0:2', '0:1']); }
    finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('root-level non-page nodes fail loading instead of disappearing on save', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    const file = join(f.dir, 'pages/001-screens.jsonl');
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace('"parent":"0:1"', '"parent":"0:0"'));
    await expect(readProject(f.dir)).rejects.toThrow('page');
  } finally { await f.cleanup(); }
});

test('page header cannot replace the authoritative CANVAS type', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    const file = join(f.dir, 'pages/001-screens.jsonl');
    const lines = (await readFile(file, 'utf8')).split('\n');
    const page = JSON.parse(lines[0]); page.type = 'TEXT'; lines[0] = JSON.stringify(page);
    await writeFile(file, lines.join('\n'));
    await expect(readProject(f.dir)).rejects.toThrow('page');
  } finally { await f.cleanup(); }
});

test('oversized node line fails preflight before existing files change', async () => {
  const f = await fixture();
  try {
    await writeProject(f.dir, f.project);
    const files = ['canvas.json', 'pages/001-screens.jsonl'];
    const before = await Promise.all(files.map((file) => readFile(join(f.dir, file), 'utf8')));
    f.project.nodes.get('12:1')!.set('text', 'a'.repeat(1_100_000));
    await expect(writeProject(f.dir, f.project)).rejects.toThrow('node');
    expect(await Promise.all(files.map((file) => readFile(join(f.dir, file), 'utf8')))).toEqual(before);
  } finally { await f.cleanup(); }
});
