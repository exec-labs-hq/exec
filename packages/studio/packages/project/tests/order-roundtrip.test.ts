import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { siblingOrderKeys } from '@exec-studio/scene-graph/order-keys';
import { createProjectGraph } from '@exec-studio/sync';
import { readOrderKey, writeOrderKey } from '@exec-studio/sync/tree/fields';
import { readProject, writeProject } from '../src';
import { fixture } from './fixture';

const invalidOrders = [
  { label: 'empty', order: '' }, { label: 'null', order: null },
  { label: 'number', order: 0 }, { label: 'boolean', order: false },
  { label: 'array', order: [] }, { label: 'object', order: {} },
];

async function refused(dir: string): Promise<boolean> {
  return readProject(dir).then(loaded => {
    loaded.project.doc.destroy();
    return false;
  }, () => true);
}

test('engine-generated long sibling keys survive a durable cold read unchanged', async () => {
  const files = await fixture(2000);
  const ids = Array.from({ length: 2000 }, (_, index) => `12:${index + 1}`);
  // Exercise the copied generator, with a fixed suffix for deterministic data.
  const keys = siblingOrderKeys(ids.map(() => undefined), { suffix: () => '!!!' });
  expect(Math.max(...keys.map(key => key.length))).toBeGreaterThan(128);
  files.project.doc.transact(() => {
    for (const [index, id] of ids.entries()) writeOrderKey(files.project.nodes.get(id)!, keys[index]!);
  });
  try {
    const saved = await writeProject(files.dir, files.project);
    const loaded = await readProject(files.dir);
    try {
      const graph = createProjectGraph(loaded.project);
      expect(graph.getNode('0:1')!.childIds).toEqual(ids);
      expect(ids.map(id => readOrderKey(loaded.project.nodes.get(id)!))).toEqual(keys);
      expect(graph.getChildren('0:1').map(node => node.name)).toEqual(
        ids.map((_, index) => `Card ${index + 1}`),
      );
      const reopened = await writeProject(files.dir, loaded.project);
      expect(reopened.changedPaths).toEqual([]);
      expect(reopened.fileHashes).toEqual(saved.fileHashes);
    } finally { loaded.project.doc.destroy(); }
  } finally { await files.cleanup(); }
});

test.each(invalidOrders)('cold read refuses $label node order', async ({ order }) => {
  const files = await fixture();
  try {
    await writeProject(files.dir, files.project);
    const path = join(files.dir, 'pages/001-screens.jsonl');
    const records = (await readFile(path, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    records[1].order = order;
    await writeFile(path, records.map(record => JSON.stringify(record)).join('\n') + '\n');
    expect(await refused(files.dir)).toBe(true);
  } finally { await files.cleanup(); }
});

test.each(invalidOrders)('cold read refuses $label supplied page order', async ({ order }) => {
  const files = await fixture();
  try {
    await writeProject(files.dir, files.project);
    const path = join(files.dir, 'pages/001-screens.jsonl');
    const records = (await readFile(path, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    records[0].order = order;
    await writeFile(path, records.map(record => JSON.stringify(record)).join('\n') + '\n');
    expect(await refused(files.dir)).toBe(true);
  } finally { await files.cleanup(); }
});

test.each(['id', 'parent'])('node %s remains subject to the existing identifier bound', async field => {
  const files = await fixture();
  try {
    await writeProject(files.dir, files.project);
    const path = join(files.dir, 'pages/001-screens.jsonl');
    const records = (await readFile(path, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    records[1][field] = '1'.repeat(129);
    await writeFile(path, records.map(record => JSON.stringify(record)).join('\n') + '\n');
    expect(await refused(files.dir)).toBe(true);
  } finally { await files.cleanup(); }
});
