// Private actual-editor/binding regression draft. RED remains to be executed.
import { afterEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { createEditor } from '@exec-studio/core/editor';
import { UndoManager } from '@exec-studio/scene-graph';
import { bindProjectGraph, createOrigin, createProjectGraph, projectDocFrom } from '@exec-studio/sync';
import { applyAuthoritativeUpdate } from '../runtime/authoritative-update.js';
import { encode } from '../runtime/project-bytes.js';
import { createNativeHostFixture, type NativeHostFixture } from './support/native-host-port.js';
import { renderSeed } from './support/native-render-seed.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const off of cleanups.splice(0).reverse()) off(); });

/** Reads one node's position from a FULL host replica (the real wire, never Host internals). */
async function hostNode(host: NativeHostFixture, id: string) {
  const snapshot = await host.readReplica();
  try {
    const node = snapshot.graph.getNode(id);
    return node ? { x: node.x, y: node.y, name: node.name } : undefined;
  } finally { snapshot.destroy(); }
}

async function fixture() {
  const host = await createNativeHostFixture();
  // Agent-origin seed through the real render tool: id and page come from the copied result and a full replica check.
  const seed = await renderSeed(host);
  const page = seed.page;
  const nodeId = seed.id;
  await host.call('project.edit', { clientId: 'client-a', edit: { kind: 'page_rename', id: page, name: 'Redo title' } });
  await host.call('undo.person', { clientId: 'client-a' });
  const history = await host.readHistory('client-a');
  expect(history.canRedo).toBe(true);
  const project = projectDocFrom(new Y.Doc());
  Y.applyUpdate(project.doc, await host.readUpdate()); // FULL exact host bytes
  const origin = createOrigin({ actor: 'person:test', clientId: 'client-a', label: 'Edit' });
  const queued: Uint8Array[] = [];
  let frontier = Y.encodeStateVector(project.doc);
  let binding!: ReturnType<typeof bindProjectGraph>;
  // The fixture observes actual engine completion, not graph microtasks. The
  // production adapter's authority/history behavior has its separate tests.
  const undo = new UndoManager({ onChange() {
    binding.flush();
    queued.push(Y.encodeStateAsUpdate(project.doc, frontier));
    frontier = Y.encodeStateVector(project.doc);
  } });
  const editor = createEditor({ graph: createProjectGraph(project), skipInitialGraphSetup: true, undo });
  editor.subscribeToGraph();
  binding = bindProjectGraph(project, editor, () => origin);
  cleanups.push(() => { binding.destroy(); editor.dispose(); project.doc.destroy(); });
  let settled = 0;
  const receiver = { project, editor, binding, settleInput: () => { settled++; editor.flushNudge(); } };
  return { host, page, nodeId, history, origin, project, editor, binding, queued, receiver, get settled() { return settled; } };
}

test('incoming authority closes an inspector preview before apply and trailing Escape/commit cannot restore its original', async () => {
  const f = await fixture();
  const preview = f.editor.beginNodePreview('Move');
  preview.update(f.nodeId, { x: 90 });
  expect(f.project.nodes.get(f.nodeId)!.get('x')).toBe(10);
  await f.host.tool('update_node', { id: f.nodeId, x: 70 }, 'agent:mcp:remote');
  const update = await f.host.readUpdate(Y.encodeStateVector(f.project.doc)); // exact host diff against the replica vector
  applyAuthoritativeUpdate(f.receiver, update);
  expect(preview.closed).toBe(true);
  preview.cancel(); preview.update(f.nodeId, { x: 120 }); preview.commit();
  await Promise.resolve();
  expect(f.editor.graph.getNode(f.nodeId)!.x).toBe(70);
  expect(f.queued).toEqual([]);
  expect(f.settled).toBe(1);
  expect(await f.host.readHistory('client-a')).toEqual(f.history);
  await f.host.call('redo.person', { clientId: 'client-a' });
  expect((await hostNode(f.host, f.page))?.name).toBe('Redo title');
});

test('settling before authority preserves one already committed update and attributes no agent fields to a second commit', async () => {
  const f = await fixture();
  const committed = f.editor.beginNodePreview('Move');
  committed.update(f.nodeId, { x: 25 }); committed.commit();
  expect(f.queued).toHaveLength(1);
  const bytes = f.queued[0];
  const pending = f.editor.beginNodePreview('Unfinished');
  pending.update(f.nodeId, { x: 90 });
  await f.host.tool('update_node', { id: f.nodeId, y: 70 }, 'agent:mcp:remote');
  applyAuthoritativeUpdate(f.receiver, await f.host.readUpdate(Y.encodeStateVector(f.project.doc)));
  pending.cancel(); pending.commit();
  await Promise.resolve();
  expect(f.editor.graph.getNode(f.nodeId)).toMatchObject({ x: 25, y: 70 });
  expect(f.queued).toEqual([bytes]);
  expect(f.queued[0]).toBe(bytes);
  await f.host.call('sync.push', {
    clientId: 'client-a', update: encode(bytes!),
    origin: { actor: 'person:test', label: 'Move' },
  });
  expect(await hostNode(f.host, f.nodeId)).toMatchObject({ x: 25, y: 70 });
  await f.host.call('undo.person', { clientId: 'client-a' });
  expect(await hostNode(f.host, f.nodeId)).toMatchObject({ x: 10, y: 70 });
});

test('a pending graph event cannot later serialize a just-imported authoritative field as local work', async () => {
  const f = await fixture();
  const localTransactions: number[] = [];
  f.project.doc.on('update', (_bytes, emitted) => {
    if (emitted === f.origin) {
      localTransactions.push(f.project.nodes.get(f.nodeId)!.get('y') as number);
    }
  });
  f.editor.graph.updateNode(f.nodeId, { x: 25 });
  await f.host.tool('update_node', { id: f.nodeId, y: 70 }, 'agent:mcp:remote');
  applyAuthoritativeUpdate(f.receiver, await f.host.readUpdate(Y.encodeStateVector(f.project.doc)));
  await Promise.resolve();
  expect(localTransactions).toEqual([10]);
  expect(f.editor.graph.getNode(f.nodeId)).toMatchObject({ x: 25, y: 70 });
  expect(f.queued).toEqual([]);
});
