import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import * as sync from '@exec-studio/sync';
import { writePage } from '@exec-studio/sync/tree/fields';
import { readProject, writeProject } from '../src';
import { add, fixture } from './fixture';

afterEach(() => vi.restoreAllMocks());

/** Observe actual reader-created Docs, after their factory's own metadata transaction. */
function observeReaderDocuments() {
  const create = sync.createProjectDoc;
  const documents: { project: sync.ProjectDoc; transactions: number }[] = [];
  vi.spyOn(sync, 'createProjectDoc').mockImplementation((init) => {
    const project = create(init);
    const observed = { project, transactions: 0 };
    project.doc.on('afterTransaction', (transaction) => {
      if (transaction.changed.size) observed.transactions++;
    });
    documents.push(observed);
    return project;
  });
  return documents;
}

test('imports 2,000 nodes in one page transaction and preserves every canonical byte', async () => {
  const files = await fixture(2_000);
  const documents = observeReaderDocuments();
  try {
    const saved = await writeProject(files.dir, files.project);
    const bytes = await Promise.all(Object.keys(saved.fileHashes).map(async (path) =>
      [path, await readFile(join(files.dir, path))] as const));
    const loaded = await readProject(files.dir);
    expect(documents).toHaveLength(1);
    // One manifest initialization, then one already-read page population.
    expect(documents[0]!.transactions).toBe(2);
    expect(loaded.project.nodes.size).toBe(2_002);
    expect(loaded.project.pages.toArray()).toEqual(['0:1']);
    expect(loaded.conflicts).toEqual([]);
    expect(loaded.fileHashes).toEqual(saved.fileHashes);
    expect(loaded.project.nodes.get('12:2000')?.get('name')).toBe('Card 2000');
    const repeated = await writeProject(files.dir, loaded.project);
    expect(repeated.changedPaths).toEqual([]);
    expect(repeated.fileHashes).toEqual(saved.fileHashes);
    for (const [path, before] of bytes) expect(await readFile(join(files.dir, path))).toEqual(before);
  } finally {
    for (const { project } of documents) project.doc.destroy();
    await files.cleanup();
  }
});

test('separate pages have separate completed transactions and retain their membership and order', async () => {
  const files = await fixture(1);
  files.project.doc.transact(() => {
    add(files.project, '0:2', 'CANVAS', '0:0', { name: 'Details', width: 0, height: 0 });
    files.project.pages.insert(1, ['0:2']);
    add(files.project, '99:1', 'RECTANGLE', '0:2', { name: 'Detail' });
    writePage(files.project.nodes.get('99:1')!, '0:2');
  });
  const documents = observeReaderDocuments();
  try {
    const saved = await writeProject(files.dir, files.project);
    const loaded = await readProject(files.dir);
    expect(documents).toHaveLength(1);
    expect(documents[0]!.transactions).toBe(3);
    expect(loaded.project.pages.toArray()).toEqual(['0:1', '0:2']);
    const graph = sync.createProjectGraph(loaded.project);
    expect(graph.getNode('0:0')!.childIds).toEqual(['0:1', '0:2']);
    expect(graph.getNode('0:1')!.childIds).toEqual(['12:1']);
    expect(graph.getNode('0:2')!.childIds).toEqual(['99:1']);
    expect(loaded.project.nodes.get('99:1')!.get('page')).toBe('0:2');
    expect((await writeProject(files.dir, loaded.project)).fileHashes).toEqual(saved.fileHashes);
  } finally {
    for (const { project } of documents) project.doc.destroy();
    await files.cleanup();
  }
});

test('a malformed line after valid nodes closes the transaction and destroys the incomplete Doc', async () => {
  const files = await fixture(3);
  const documents = observeReaderDocuments();
  try {
    await writeProject(files.dir, files.project);
    const page = join(files.dir, 'pages/001-screens.jsonl');
    const lines = (await readFile(page, 'utf8')).trimEnd().split('\n');
    lines[lines.length - 1] = '{';
    await writeFile(page, `${lines.join('\n')}\n`);
    await expect(readProject(files.dir)).rejects.toThrow();
    expect(documents).toHaveLength(1);
    expect(documents[0]!.project.nodes.has('12:1')).toBe(true);
    expect(documents[0]!.project.nodes.has('12:3')).toBe(false);
    expect(documents[0]!.project.doc.isDestroyed).toBe(true);
    expect(documents[0]!.transactions).toBe(2);
    expect(await readFile(page, 'utf8')).toBe(`${lines.join('\n')}\n`);
  } finally {
    for (const { project } of documents) project.doc.destroy();
    await files.cleanup();
  }
});
