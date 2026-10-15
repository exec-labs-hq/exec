import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { StudioWorkspaceContext, type StudioWorkspaceOwner } from '../runtime/workspace-context.js';
import { useCanvasComposerContext, type CanvasComposerContext } from '../composer/runtime/useCanvasComposerContext.js';
import { freezeStart } from '../agent/model/start-request.js';
import { createFixture, type Fixture } from './support/inspector-fixture.js';

const tab: CanvasWorkspaceTab = { id: 'tab-a', kind: 'canvas', threadId: 'thread', projectId: 'cp_1', slug: 'a', title: 'Sunrise', pageId: null };
let fixture: Fixture;
let lifetime: string;
let live: boolean;
let listeners: Set<() => void>;
let session: { subscribe: (l: () => void) => () => void; getSnapshot: () => unknown };
let seen: CanvasComposerContext;

function Probe({ current = tab as CanvasWorkspaceTab | null }) {
  seen = useCanvasComposerContext(current);
  return null;
}
const mount = async (current: CanvasWorkspaceTab | null = tab) => {
  const owner = {
    get lifetimeKey() { return lifetime; },
    lookup: vi.fn(() => (live ? session : null)),
    subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    getSnapshot: () => ({ lifetimeKey: lifetime }),
  } as unknown as StudioWorkspaceOwner;
  await act(async () => fixture.root.render(
    <StudioWorkspaceContext.Provider value={owner}><Probe current={current} /></StudioWorkspaceContext.Provider>,
  ));
};
const notify = () => act(async () => { for (const l of [...listeners]) l(); });
const g = () => fixture.editor.graph;
const page = () => fixture.editor.state.currentPageId;
const node = (type: Parameters<ReturnType<typeof g>['createNode']>[0], name: string, extra: Record<string, unknown> = {}) =>
  g().createNode(type, page(), { name, width: 10, height: 10, ...extra });
const select = (...ids: string[]) => act(async () => fixture.editor.select(ids));
const labels = () => seen.contextItems.map((item) => item.label);

beforeEach(() => {
  fixture = createFixture(); lifetime = 'L1'; live = true; listeners = new Set();
  session = { subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); }, getSnapshot: () => fixture.view };
});
afterEach(async () => fixture.dispose());


test('explicit chips show without any selection, replace earlier explicit chips and keep the selection untouched', async () => {
  const a = node('FRAME', 'Hero'); const b = node('RECTANGLE', 'Card');
  await mount();
  let ok = false;
  await act(async () => { ok = seen.setExplicit([a.id], null); });
  expect(ok).toBe(true);
  expect(labels()).toEqual(['Hero']);
  expect([...fixture.editor.state.selectedIds]).toEqual([]);
  await act(async () => { seen.setExplicit([b.id], null); });
  expect(labels()).toEqual(['Card']);
  expect(seen.snapshot!.chips.map((chip) => chip.nodeId)).toEqual([b.id]);
});

test('an explicit layer that no longer exists is refused and nothing changes', async () => {
  const a = node('FRAME', 'Hero');
  await mount();
  await act(async () => { seen.setExplicit([a.id], null); });
  let ok = true;
  await act(async () => { ok = seen.setExplicit(['9:9'], null); });
  expect(ok).toBe(false);
  expect(labels()).toEqual(['Hero']);
});

test('without a live ready session nothing can be set', async () => {
  const a = node('FRAME', 'Hero');
  live = false;
  await mount();
  let ok = true;
  await act(async () => { ok = seen.setExplicit([a.id], null); });
  expect(ok).toBe(false);
  expect(seen.snapshot).toBeNull();
});

test('a placement is a Here chip and a snapshot field, survives selection changes and is removed by its chip', async () => {
  const a = node('FRAME', 'Hero');
  await mount();
  await act(async () => { seen.setExplicit([], { at: { x: 40, y: -8 } }); });
  expect(seen.snapshot!.placement).toEqual({ at: { x: 40, y: -8 } });
  expect(seen.contextItems).toEqual([{ id: 'canvas:here', label: 'Here', detail: 'Placement: here', text: '', glyph: 'here' }]);
  await select(a.id);
  expect(seen.snapshot!.placement).toEqual({ at: { x: 40, y: -8 } });
  expect(labels()).toEqual(['Here', 'Hero']);
  await act(async () => seen.remove('canvas:here'));
  expect(seen.snapshot!.placement).toBeNull();
  expect(labels()).toEqual(['Hero']);
  expect([...fixture.editor.state.selectedIds]).toEqual([a.id]);
});

test('consume clears the captured placement and explicit chips only while the capture is current', async () => {
  const a = node('FRAME', 'Hero');
  await mount();
  await act(async () => { seen.setExplicit([a.id], { at: { x: 1, y: 2 } }); });
  const stale = seen.snapshot!;
  await select(a.id);
  await act(async () => seen.consume(stale));
  expect(seen.snapshot!.placement).toEqual({ at: { x: 1, y: 2 } });
  const current = seen.snapshot!;
  await act(async () => seen.consume(current));
  expect(seen.snapshot!.placement).toBeNull();
  expect(labels()).toEqual([]);
});

test('the captured placement is the one the start request carries', async () => {
  await mount();
  await act(async () => { seen.setExplicit([], { at: { x: 5, y: 6 } }); });
  const frozen = freezeStart({
    projectId: 'cp_1', tabId: 'tab-a', threadId: 'thread', instruction: 'x', harnessId: 'h', modelId: 'm', agentLabel: 'A',
    imageModel: null, selection: seen.snapshot!.chips, ...(seen.snapshot!.placement ? { placement: seen.snapshot!.placement } : {}),
  });
  expect(frozen?.placement).toEqual({ at: { x: 5, y: 6 } });
});
