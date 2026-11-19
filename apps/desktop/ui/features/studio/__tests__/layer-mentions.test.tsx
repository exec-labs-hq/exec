import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LayerNode } from '@exec-studio/input/layers/types';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { ComposerMentionSource } from '../../conversations/composer/context/public.js';

const build = vi.hoisted(() => ({ spy: vi.fn() }));
vi.mock('../composer/model/layer-mentions.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../composer/model/layer-mentions.js')>();
  build.spy.mockImplementation(original.buildLayerMentionTreeModel);
  return { ...original, buildLayerMentionTreeModel: build.spy };
});
import { MENTION_VISIT_BOUND, searchLayerModel } from '../composer/model/layer-mentions.js';
import { StudioWorkspaceContext, type StudioWorkspaceOwner } from '../runtime/workspace-context.js';
import { useCanvasComposerContext, type CanvasComposerContext } from '../composer/runtime/useCanvasComposerContext.js';
import { useLayerMentionSource } from '../composer/runtime/useLayerMentionSource.js';
import { createFixture, type Fixture } from './support/inspector-fixture.js';

const tab: CanvasWorkspaceTab = { id: 't', kind: 'canvas', threadId: 'th', projectId: 'p', slug: 's', title: 'T', pageId: null };
const layer = (id: string, name: string, type = 'FRAME'): LayerNode => ({ id, name, type, visible: true, locked: false } as unknown as LayerNode);
const modelOf = (nodes: LayerNode[]) => ({ items: nodes, byId: new Map(nodes.map((n) => [n.id, n])) });

test('rows are capped at the limit in tree order and the result says more exist', () => {
  const model = modelOf(Array.from({ length: 30 }, (_, i) => layer(`${i}`, `Card ${i}`)));
  const result = searchLayerModel(model, 'card', 12);
  expect(result.options.map((o) => o.label)).toEqual(Array.from({ length: 12 }, (_, i) => `Card ${i}`));
  expect(result.truncated).toBe(true);
});

test('matching is a case-insensitive substring on the name and exact fits are not truncated', () => {
  const model = modelOf([layer('1', 'Hero Title', 'TEXT'), layer('2', 'Footer'), layer('3', 'hero image')]);
  const result = searchLayerModel(model, 'HERO', 12);
  expect(result.options).toEqual([
    { id: '1', label: 'Hero Title', detail: 'Hero Title (text)', glyph: 'text' },
    { id: '3', label: 'hero image', detail: 'hero image (frame)', glyph: 'frame' },
  ]);
  expect(result.truncated).toBe(false);
  expect(searchLayerModel(model, '', 12).options).toHaveLength(3);
});

test('a huge page stops at the visit bound instead of walking every entry', () => {
  let visited = 0;
  const byId = new Map<string, LayerNode>();
  for (let i = 0; i < MENTION_VISIT_BOUND + 50; i += 1) byId.set(`${i}`, layer(`${i}`, 'other'));
  const counting = { items: [], byId: new Proxy(byId, { get(target, key) {
    if (key === 'values') return () => { const it = target.values(); return { [Symbol.iterator]() { return this; }, next() { visited += 1; return it.next(); } }; };
    const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
  } }) } as ReturnType<typeof modelOf>;
  const result = searchLayerModel(counting, 'zzz', 12);
  expect(result).toEqual({ options: [], truncated: true });
  expect(visited).toBeLessThanOrEqual(MENTION_VISIT_BOUND + 1);
});

let fixture: Fixture; let source: ComposerMentionSource | null; let context: CanvasComposerContext;
function Probe() {
  context = useCanvasComposerContext(tab);
  source = useLayerMentionSource(tab, context);
  return null;
}
const mount = async () => {
  const session = { subscribe: () => () => {}, getSnapshot: () => fixture.view };
  const owner = { lookup: () => session, subscribe: () => () => {}, getSnapshot: () => ({ lifetimeKey: 'L' }) } as unknown as StudioWorkspaceOwner;
  await act(async () => fixture.root.render(<StudioWorkspaceContext.Provider value={owner}><Probe /></StudioWorkspaceContext.Provider>));
};
const add = (type: 'FRAME' | 'TEXT', name: string, parent?: string) =>
  fixture.editor.graph.createNode(type, parent ?? fixture.editor.state.currentPageId, { name, width: 5, height: 5 });
beforeEach(() => { fixture = createFixture(); build.spy.mockClear(); });
afterEach(async () => fixture.dispose());

test('the source lists current page layers, including nested ones, and builds the model once per palette session', async () => {
  const hero = add('FRAME', 'Hero');
  add('TEXT', 'Hero title', hero.id);
  const second = fixture.editor.graph.addPage('Other');
  fixture.editor.graph.createNode('FRAME', second.id, { name: 'Hero elsewhere', width: 1, height: 1 });
  await mount();
  expect(source!.search('', 12).options.map((o) => o.label)).toEqual(['Hero', 'Hero title']);
  source!.search('h', 12); source!.search('he', 12); source!.search('her', 12);
  expect(build.spy).toHaveBeenCalledExactlyOnceWith(fixture.editor.graph, fixture.editor.state.currentPageId);
  await mount(); // an unrelated re-render keeps the same session
  source!.search('hero', 12);
  expect(build.spy).toHaveBeenCalledOnce();
  source!.search('', 12);
  expect(build.spy).toHaveBeenCalledTimes(2);
});

test('the source never walks the graph through the unbounded traversals', async () => {
  add('FRAME', 'Hero');
  const graph = fixture.editor.graph as unknown as Record<string, (...args: unknown[]) => unknown>;
  const spies = ['getLayerTree', 'flattenTree', 'findAll', 'find_nodes'].filter((name) => typeof graph[name] === 'function')
    .map((name) => vi.spyOn(graph, name));
  await mount();
  source!.search('he', 12);
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
});

test('selecting a live layer adds it as an explicit chip, and a deleted layer reports stale', async () => {
  const hero = add('FRAME', 'Hero'); const gone = add('FRAME', 'Gone');
  await mount();
  let ok = false;
  await act(async () => { ok = source!.onSelect(hero.id); });
  expect(ok).toBe(true);
  expect(context.contextItems.map((i) => i.label)).toEqual(['Hero']);
  await act(async () => fixture.editor.graph.deleteNode(gone.id));
  await act(async () => { ok = source!.onSelect(gone.id); });
  expect(ok).toBe(false);
});

test('names are data: control characters never reach an option label', async () => {
  add('FRAME', 'Evil\n\u0007Name');
  await mount();
  expect(source!.search('evil', 12).options[0]!.label).toBe('Evil Name');
});
