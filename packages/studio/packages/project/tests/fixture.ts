import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDefaultNode, type SceneNode } from '@exec-studio/scene-graph';
import { createProjectDoc, type ProjectDoc } from '@exec-studio/sync';
import { encodeNodeForYjs } from '@exec-studio/sync/codec';
import { claimRoot, markTreeFormat, writeParentEntry, writeRootEntries, writeOrderKey, writePage } from '@exec-studio/sync/tree/fields';
import * as Y from 'yjs';

export async function fixture(count = 1) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'studio-project-'));
  const project = createProjectDoc({ id: 'cp_11111111-1111-4111-8111-111111111111',
    title: 'Onboarding', createdAt: '2026-10-10T00:00:00Z' });
  project.doc.transact(() => {
    add(project, '0:0', 'FRAME', null, { name: 'Document', width: 0, height: 0 });
    claimRoot(project.meta, '0:0'); markTreeFormat(project.meta);
    add(project, '0:1', 'CANVAS', '0:0', { name: 'Screens', width: 0, height: 0 });
    project.pages.insert(0, ['0:1']);
    for (let index = 0; index < count; index++) {
      add(project, `12:${index + 1}`, 'RECTANGLE', '0:1', { name: `Card ${index + 1}`, x: index * 12.345678 });
    }
  });
  return { dir, project, cleanup: async () => { project.doc.destroy(); await rm(dir, { recursive: true, force: true }); } };
}

export function add(project: ProjectDoc, id: string, type: SceneNode['type'], parent: string | null,
  props: Partial<SceneNode> = {}): void {
  const node = createDefaultNode(() => id, type, props);
  const map = new Y.Map<unknown>(Object.entries(encodeNodeForYjs(node)));
  project.nodes.set(id, map);
  if (parent) writeParentEntry(map, parent, 0); else writeRootEntries(map);
  writeOrderKey(map, id === '0:1' ? 'a0' : String(Number(id.split(':')[1])).padStart(6, '0'));
  writePage(map, '0:1');
}
