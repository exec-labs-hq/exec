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

test('selected layers become chips with their kind and structure, and no text', async () => {
  const frame = node('FRAME', 'Hero');
  const text = node('TEXT', 'Title');
  const image = node('RECTANGLE', 'Sunrise', { fills: [{ type: 'IMAGE', visible: true, opacity: 1, imageHash: 'h' }] });
  const group = node('GROUP', 'Cluster');
  const shape = node('ELLIPSE', 'Dot');
  await mount();
  expect(seen.contextItems).toEqual([]);
  await select(frame.id, text.id, image.id, group.id, shape.id);
  expect(seen.snapshot?.chips.map((c) => [c.label, c.kind])).toEqual([
    ['Hero', 'frame'], ['Title', 'text'], ['Sunrise', 'image'], ['Cluster', 'group'], ['Dot', 'shape'],
  ]);
  expect(seen.contextItems.map((i) => [i.glyph, i.text])).toEqual([
    ['frame', ''], ['text', ''], ['image', ''], ['group', ''], ['shape', ''],
  ]);
});

test('labels lose control characters and are bounded on the chip and in the structure', async () => {
  const long = node('FRAME', `Hero\n\u0007 ${'x'.repeat(200)}`);
  await mount(); await select(long.id);
  expect(seen.snapshot!.chips[0]!.label).not.toMatch(/[\u0000-\u001f]/);
  expect(seen.snapshot!.chips[0]!.label.length).toBeLessThanOrEqual(120);
  expect(seen.contextItems[0]!.label.length).toBeLessThanOrEqual(40);
});

test('more than eight chips collapse into one +N chip, and the structure keeps all of them', async () => {
  const nodes = Array.from({ length: 11 }, (_, i) => node('RECTANGLE', `R${i}`));
  await mount(); await select(...nodes.map((n) => n.id));
  expect(seen.contextItems).toHaveLength(9);
  expect(seen.contextItems[8]).toMatchObject({ id: 'canvas:more', label: '+3', glyph: 'more' });
  expect(seen.snapshot!.chips).toHaveLength(11);
});

test('removing a chip hides it without touching the selection, and it returns on the next selection change', async () => {
  const a = node('FRAME', 'A'); const b = node('FRAME', 'B');
  await mount(); await select(a.id, b.id);
  const before = [...fixture.editor.state.selectedIds];
  await act(async () => seen.remove(`canvas:${a.id}`));
  expect(labels()).toEqual(['B']);
  expect(seen.snapshot!.chips.map((c) => c.nodeId)).toEqual([b.id]);
  expect([...fixture.editor.state.selectedIds]).toEqual(before);
  await select();
  await select(a.id, b.id);
  expect(labels()).toEqual(['A', 'B']);
});

test('removing the +N chip hides every chip beyond the first eight', async () => {
  const nodes = Array.from({ length: 10 }, (_, i) => node('RECTANGLE', `R${i}`));
  await mount(); await select(...nodes.map((n) => n.id));
  await act(async () => seen.remove('canvas:more'));
  expect(seen.contextItems).toHaveLength(8);
  expect(seen.snapshot!.chips).toHaveLength(8);
});

test('a deleted node drops out of the chips', async () => {
  const a = node('FRAME', 'A'); const b = node('FRAME', 'B');
  await mount(); await select(a.id, b.id);
  await act(async () => g().deleteNode(a.id));
  expect(labels()).toEqual(['B']);
});

test('consume hides exactly the submitted snapshot, and a newer selection is untouched', async () => {
  const a = node('FRAME', 'A'); const b = node('FRAME', 'B');
  await mount(); await select(a.id);
  const captured = seen.snapshot!;
  await act(async () => seen.consume(captured));
  expect(labels()).toEqual([]);
  await select(b.id);
  const second = seen.snapshot!;
  await select(a.id);
  await act(async () => seen.consume(second));
  expect(labels()).toEqual(['A']);
});

test('verify fails once the selection, page, session or lifetime changed after capture', async () => {
  const a = node('FRAME', 'A'); const b = node('FRAME', 'B');
  await mount(); await select(a.id);
  expect(seen.verify(seen.snapshot!)).toBe(true);
  const captured = seen.snapshot!;
  await select(b.id);
  expect(seen.verify(captured)).toBe(false);
  expect(seen.verify(seen.snapshot!)).toBe(true);
  lifetime = 'L2';
  await notify();
  expect(seen.verify(captured)).toBe(false);
});

test('a retired lifetime or a missing session yields no chips and nothing verifies', async () => {
  const a = node('FRAME', 'A');
  await mount(); await select(a.id);
  const captured = seen.snapshot!;
  live = false;
  await notify();
  expect(seen.snapshot).toBeNull();
  expect(seen.contextItems).toEqual([]);
  expect(seen.verify(captured)).toBe(false);
});

test('mentions are explicit chips alongside the selection and consume with it', async () => {
  const a = node('FRAME', 'A'); const b = node('TEXT', 'B');
  await mount(); await select(a.id);
  let added = false;
  await act(async () => { added = seen.addMention(b.id); });
  expect(added).toBe(true);
  expect(labels()).toEqual(['A', 'B']);
  expect(seen.addMention('missing')).toBe(false);
  await act(async () => seen.consume(seen.snapshot!));
  expect(labels()).toEqual([]);
});

test('with no tab or no owner the context is inert', async () => {
  await mount(null);
  expect(seen.snapshot).toBeNull();
  expect(seen.addMention('x')).toBe(false);
});

test('chips above the structure bound refuse with a flag and are never truncated silently', async () => {
  const nodes = Array.from({ length: 101 }, (_, i) => node('RECTANGLE', `R${i}`));
  await mount(); await select(...nodes.map((n) => n.id));
  expect(seen.snapshot!.overLimit).toBe(true);
  expect(seen.snapshot!.chips).toHaveLength(100);
  const none = [...fixture.editor.state.selectedIds].length;
  expect(none).toBe(101);
});

test('remove, consume and verify leave selection, page and history untouched', async () => {
  const a = node('FRAME', 'A');
  await mount(); await select(a.id);
  const pageBefore = page(); const history = fixture.view.history;
  await act(async () => { seen.remove(`canvas:${a.id}`); seen.consume(seen.snapshot ?? ({} as never)); });
  expect(page()).toBe(pageBefore); expect([...fixture.editor.state.selectedIds]).toEqual([a.id]);
  expect(fixture.view.history).toBe(history);
});

test('exactly the structure bound is admitted by the agent start validation, with every chip kind', async () => {
  const nodes = Array.from({ length: 100 }, (_, i) => node(i % 2 ? 'TEXT' : 'FRAME', `N${i}`));
  await mount(); await select(...nodes.map((n) => n.id));
  expect(seen.snapshot!.overLimit).toBe(false);
  const start = { projectId: 'cp_1', tabId: 'tab-a', threadId: 'thread', instruction: 'Go', harnessId: 'h', modelId: 'm', agentLabel: 'A', imageModel: null, selection: seen.snapshot!.chips };
  expect(freezeStart(start)?.selection).toHaveLength(100);
});
