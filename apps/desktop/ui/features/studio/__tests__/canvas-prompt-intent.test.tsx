import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { StudioWorkspaceContext, type StudioWorkspaceOwner } from '../runtime/workspace-context.js';
import { useCanvasPromptIntent, type CanvasPromptIntentPorts, type CanvasPromptIntentResult } from '../composer/runtime/useCanvasPromptIntent.js';
import type { CanvasPromptIntent } from '../model/chrome.js';
import { createFixture, type Fixture } from './support/inspector-fixture.js';

const tab: CanvasWorkspaceTab = { id: 'tab-a', kind: 'canvas', threadId: 'thread', projectId: 'cp_1', slug: 'a', title: 'Sunrise', pageId: null };
let fixture: Fixture;
let live: boolean;
let state: 'ready' | 'loading';
let generations: Map<string, unknown>;
let run: (intent: CanvasPromptIntent) => CanvasPromptIntentResult;
let calls: string[];
let ports: CanvasPromptIntentPorts;

function Probe() {
  const focus = useCanvasPromptIntent(ports);
  run = (intent) => focus(tab, intent);
  return null;
}
const mount = async () => {
  const session = { subscribe: () => () => {}, getSnapshot: () => ({ ...fixture.view, state, project: { generations } }) };
  const owner = {
    lookup: vi.fn(() => (live ? session : null)),
    subscribe: () => () => {},
    getSnapshot: () => ({ lifetimeKey: 'L1' }),
  } as unknown as StudioWorkspaceOwner;
  await act(async () => fixture.root.render(<StudioWorkspaceContext.Provider value={owner}><Probe /></StudioWorkspaceContext.Provider>));
};
const g = () => fixture.editor.graph;
const page = () => fixture.editor.state.currentPageId;
const node = (type: Parameters<ReturnType<typeof g>['createNode']>[0], name: string, extra: Record<string, unknown> = {}) =>
  g().createNode(type, page(), { name, width: 10, height: 10, ...extra });
const image = [{ type: 'IMAGE', visible: true, opacity: 1, imageHash: 'h' }];

beforeEach(() => {
  fixture = createFixture(); live = true; state = 'ready'; generations = new Map(); calls = [];
  ports = {
    pinCanvas: vi.fn((id: string) => { calls.push(`pin:${id}`); }),
    requestFocus: vi.fn(() => { calls.push('focus'); }),
    postDraft: vi.fn((request) => { calls.push(`draft:${request.targetTabId}:${request.text}`); }),
    setExplicit: vi.fn((id, nodeIds, placement) => { calls.push(`explicit:${id}:${nodeIds.join(',')}:${placement ? `${placement.at.x},${placement.at.y}` : '-'}`); }),
  };
});
afterEach(async () => fixture.dispose());
const go = async (intent: CanvasPromptIntent) => { let result: CanvasPromptIntentResult = 'stale'; await act(async () => { result = run(intent); }); return result; };

test('selection pins the Canvas and focuses the prompt without text or chips, leaving the selection alone', async () => {
  const a = node('FRAME', 'Hero');
  fixture.editor.select([a.id]);
  await mount();
  expect(await go({ kind: 'selection' })).toBe('queued');
  expect(calls).toEqual(['pin:tab-a', 'focus']);
  expect([...fixture.editor.state.selectedIds]).toEqual([a.id]);
});

test('selection with nothing selected is unavailable and touches nothing', async () => {
  await mount();
  expect(await go({ kind: 'selection' })).toBe('unavailable');
  expect(calls).toEqual([]);
});

test('timeline_audio pins the Canvas and focuses the prompt even with nothing selected', async () => {
  await mount();
  expect(await go({ kind: 'timeline_audio' })).toBe('queued');
  expect(calls).toEqual(['pin:tab-a', 'focus']);
});

test('generate here pins, sets the placement, posts the draft for this tab, then focuses', async () => {
  await mount();
  expect(await go({ kind: 'generate_here', at: { x: 12, y: -4 } })).toBe('queued');
  expect(calls).toEqual(['pin:tab-a', 'explicit:tab-a::12,-4', 'draft:tab-a:Generate an image here: ', 'focus']);
});

test('generate into a fill target sets that node as the explicit chip and prefills', async () => {
  const frame = node('FRAME', 'Hero');
  await mount();
  expect(await go({ kind: 'generate_into', nodeId: frame.id })).toBe('queued');
  expect(calls).toEqual(['pin:tab-a', `explicit:tab-a:${frame.id}:-`, 'draft:tab-a:Generate an image for this: ', 'focus']);
});

test('new version of an image node prefills with that node', async () => {
  const photo = node('RECTANGLE', 'Photo', { fills: image });
  await mount();
  expect(await go({ kind: 'new_version', nodeId: photo.id })).toBe('queued');
  expect(calls).toEqual(['pin:tab-a', `explicit:tab-a:${photo.id}:-`, 'draft:tab-a:A new version of this: ', 'focus']);
});

test.each([
  ['a text layer', () => node('TEXT', 'T'), 'generate_into'],
  ['a layer that already has an image', () => node('RECTANGLE', 'P', { fills: image }), 'generate_into'],
  ['a layer without an image', () => node('FRAME', 'F'), 'new_version'],
  ['a layer that is gone', () => ({ id: '9:9' }), 'new_version'],
] as const)('%s is unavailable: nothing is pinned, posted or focused', async (_name, make, kind) => {
  const target = make();
  await mount();
  expect(await go({ kind, nodeId: target.id })).toBe('unavailable');
  expect(calls).toEqual([]);
});

test('a layer whose generation is still running is unavailable for generate into', async () => {
  const frame = node('FRAME', 'Hero');
  generations = new Map([['g1', { get: (key: string) => (key === 'state' ? 'running' : { placeholders: [frame.id] }) }]]);
  await mount();
  expect(await go({ kind: 'generate_into', nodeId: frame.id })).toBe('unavailable');
  expect(calls).toEqual([]);
});

test('a non-finite point is unavailable', async () => {
  await mount();
  expect(await go({ kind: 'generate_here', at: { x: Number.NaN, y: 0 } })).toBe('unavailable');
  expect(calls).toEqual([]);
});

test('a tab without a live ready session is stale and nothing is pinned, posted or focused', async () => {
  const frame = node('FRAME', 'Hero');
  live = false;
  await mount();
  expect(await go({ kind: 'generate_into', nodeId: frame.id })).toBe('stale');
  live = true; state = 'loading';
  await mount();
  expect(await go({ kind: 'generate_into', nodeId: frame.id })).toBe('stale');
  expect(calls).toEqual([]);
});

test('the intent never changes the selection or the current page', async () => {
  const frame = node('FRAME', 'Hero');
  const other = node('FRAME', 'Other');
  fixture.editor.select([other.id]);
  await mount();
  const pageBefore = page();
  await go({ kind: 'generate_into', nodeId: frame.id });
  expect([...fixture.editor.state.selectedIds]).toEqual([other.id]);
  expect(page()).toBe(pageBefore);
});
