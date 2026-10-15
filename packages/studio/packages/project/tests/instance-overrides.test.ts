import { expect, test } from 'vitest';
import { projectDocFrom } from '@exec-studio/sync';
import { decodeNodeFromYjs } from '@exec-studio/sync/codec';
import * as Y from 'yjs';
import { readProject, writeProject } from '../src';
import { fixture, add } from './fixture';

const overrides = () => ({ self: new Map<string, unknown>([['name', 'Primary'], ['maxLines', undefined]]),
  descendants: new Map([['12:9', new Map<string, unknown>([['text', 'Welcome']])]]) });

test('instance overrides survive an encoded Yjs replica with explicit undefined values', async () => {
  const f = await fixture();
  const replica = projectDocFrom(new Y.Doc());
  try {
    add(f.project, '12:2', 'INSTANCE', '0:1', { instanceOverrides: overrides() });
    Y.applyUpdate(replica.doc, Y.encodeStateAsUpdate(f.project.doc));
    const decoded = decodeNodeFromYjs(replica.nodes.get('12:2')!);
    expect(decoded.instanceOverrides).toEqual(overrides());
  } finally { replica.doc.destroy(); await f.cleanup(); }
});

test('instance overrides use upstream serialization in files and restore exactly', async () => {
  const f = await fixture();
  try {
    add(f.project, '12:2', 'INSTANCE', '0:1', { instanceOverrides: overrides() });
    await writeProject(f.dir, f.project);
    const loaded = await readProject(f.dir);
    try {
      expect(decodeNodeFromYjs(loaded.project.nodes.get('12:2')!).instanceOverrides).toEqual(overrides());
      expect((await writeProject(f.dir, loaded.project)).changedPaths).toEqual([]);
    } finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});
