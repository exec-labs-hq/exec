import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';

const studio = vi.hoisted(() => ({
  chips: {} as Record<string, unknown>, image: {} as Record<string, unknown>, source: { search: vi.fn(), onSelect: vi.fn() },
  intentPorts: null as null | Record<string, (...args: unknown[]) => void>,
}));
vi.mock('../../../../features/studio/public.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCanvasComposerContext: () => studio.chips,
  useImageModelChoice: () => studio.image,
  useLayerMentionSource: () => studio.source,
  CanvasGenerateModelPill: () => null,
  useCanvasPromptIntent: (ports: Record<string, (...args: unknown[]) => void>) => {
    studio.intentPorts = ports;
    return (candidate: { id: string }, intent: unknown) => { ports.pinCanvas!(candidate.id); return intent ? 'queued' : 'stale'; };
  },
}));
import { useConsoleCanvasComposer, type ConsoleCanvasComposer } from '../runtime/useConsoleCanvasComposer.js';

const tab: CanvasWorkspaceTab = { id: 'c', kind: 'canvas', threadId: 't', projectId: 'p', slug: 's', title: 'T', pageId: null };
const finding = { id: 'finding-1', label: 'F', detail: 'F', text: 'finding' };
const chip = { id: 'canvas:1', label: 'Hero', detail: 'Hero (frame)', text: '', glyph: 'frame' as const };
let root: Root; let host: HTMLDivElement; let seen: ConsoleCanvasComposer;
const removeRuntime = vi.fn(); const consumeRuntime = vi.fn();
const pinCanvas = vi.fn(); const releaseCanvasPin = vi.fn(); const requestFocus = vi.fn(); const postDraft = vi.fn();
function Probe({ canvas }: { canvas: CanvasWorkspaceTab | null }) {
  seen = useConsoleCanvasComposer({ promptCanvas: canvas, contextItems: [finding], onRemoveContextItem: removeRuntime, onContextConsumed: consumeRuntime, pinCanvas, releaseCanvasPin, requestFocus, postDraft });
  return null;
}
const mount = (canvas: CanvasWorkspaceTab | null) => act(async () => root.render(<Probe canvas={canvas} />));
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.clearAllMocks();
  const snapshot = { identity: {}, revision: 1, chips: [{ nodeId: '1', label: 'Hero', kind: 'frame' }], overLimit: false };
  studio.chips = { snapshot, contextItems: [chip], remove: vi.fn(), consume: vi.fn(), verify: vi.fn(() => true), addMention: vi.fn(), setExplicit: vi.fn(() => true) };
  studio.image = {
    choice: { ref: 'v:a', source: 'run' }, saved: { model: null, params: {} }, choose: vi.fn(), persist: vi.fn(),
    catalog: { status: 'ready', stale: false, retry: vi.fn(), catalog: { models: [{ ref: 'v:a', name: 'Alpha' }] } },
  };
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('without a focused Canvas the ordinary composer values pass through untouched', async () => {
  await mount(null);
  expect(seen.canvasContextTabId).toBeNull();
  expect(seen.contextItems).toEqual([finding]);
  expect(seen.selectorAccessory).toBeNull();
  expect(seen.mentionSource).toBeNull();
  expect(seen.onRemoveContextItem).toBe(removeRuntime);
  expect(seen.onContextConsumed).toBe(consumeRuntime);
});

test('a focused Canvas adds one canvas chip carrying its id, selection and generate model, ahead of the other chips', async () => {
  await mount(tab);
  expect(seen.canvasContextTabId).toBe('c');
  expect(seen.contextItems.map((item) => item.id)).toEqual(['canvas:context', 'canvas:1', 'finding-1']);
  expect(seen.selectorAccessory).not.toBeNull();
  expect(seen.mentionSource).toBe(studio.source);
  const text = seen.contextItems[0]!.text;
  expect(text).toContain('canvas id p');
  expect(text).toContain('Selected: Hero (frame, id 1)');
  expect(text).toContain('Generate model: Alpha (v:a)');
  expect(text).toContain('exec-canvas-guide');
  expect(text).not.toContain('draft');
});

test('a draft Canvas supplies its stable ID and drawing context while staying private', async () => {
  await mount({ ...tab, title: 'Flow map', draft: true });
  const context = seen.contextItems[0]!;
  expect(context.detail).toBe('Canvas: Flow map (private draft)');
  expect(context.text).toContain('canvas id p');
  expect(context.text).toContain('read_drawing');
  expect(context.text).toContain('edit_drawing');
  expect(context.text).toContain('leave it unpublished');
  expect(seen.selectorAccessory).not.toBeNull();
});

const timeline = { width: 1920, height: 1080, fps: 30, durationF: 90, clips: 2, pending: 0, tracks: { video: 1 } };

test('an editor tab adds one video chip with the timeline, and offers no canvas selection, layer chips or @layer mentions', async () => {
  studio.chips = { ...studio.chips, timeline };
  await mount({ ...tab, title: 'Promo', surface: 'editor' });
  expect(seen.canvasContextTabId).toBe('c');
  expect(seen.contextItems.map((item) => item.id)).toEqual(['canvas:context', 'finding-1']);
  expect(seen.mentionSource).toBeNull();
  expect(seen.selectorAccessory).not.toBeNull();
  const context = seen.contextItems[0]!;
  expect(context.detail).toBe('Video: Promo');
  expect(context.text).toContain('Exec video editor for "Promo"');
  expect(context.text).toContain('Timeline: 1920x1080');
  expect(context.text).not.toContain('Selected:');
  expect(context.text).not.toContain('exec-canvas-guide');
});

test('the editor consumes no canvas selection snapshot when its message is sent', async () => {
  await mount({ ...tab, surface: 'editor' });
  seen.onContextConsumed();
  expect(consumeRuntime).toHaveBeenCalledOnce();
  expect(studio.chips.consume).not.toHaveBeenCalled();
});

test('a design canvas leaves the timeline out of its chat context', async () => {
  studio.chips = { ...studio.chips, timeline };
  await mount(tab);
  expect(seen.contextItems[0]!.text).not.toContain('Timeline:');
});

test('remove routes layer chips to the canvas owner, the canvas chip to releasing the focus, and the rest to the ordinary owner', async () => {
  await mount(tab);
  seen.onRemoveContextItem('canvas:1');
  expect(studio.chips.remove).toHaveBeenCalledExactlyOnceWith('canvas:1');
  expect(removeRuntime).not.toHaveBeenCalled();
  expect(releaseCanvasPin).not.toHaveBeenCalled();
  seen.onRemoveContextItem('canvas:context');
  expect(releaseCanvasPin).toHaveBeenCalledOnce();
  expect(studio.chips.remove).toHaveBeenCalledOnce();
  seen.onRemoveContextItem('finding-1');
  expect(removeRuntime).toHaveBeenCalledExactlyOnceWith('finding-1');
});

test('consume runs the ordinary clear and consumes exactly the snapshot of its own render', async () => {
  await mount(tab);
  const captured = (studio.chips as { snapshot: unknown }).snapshot;
  seen.onContextConsumed();
  expect(consumeRuntime).toHaveBeenCalledOnce();
  expect(studio.chips.consume).toHaveBeenCalledExactlyOnceWith(captured);
});

test('focusPrompt runs the studio intent with the dock ports for the tab it was asked about', async () => {
  await mount(tab);
  expect(seen.focusPrompt(tab, { kind: 'selection' })).toBe('queued');
  expect(pinCanvas).toHaveBeenCalledExactlyOnceWith('c');
  studio.intentPorts!.requestFocus!();
  studio.intentPorts!.postDraft!({ targetTabId: 'c', text: 'x' });
  expect(requestFocus).toHaveBeenCalledOnce();
  expect(postDraft).toHaveBeenCalledExactlyOnceWith({ targetTabId: 'c', text: 'x' });
});

test('explicit chips requested in the same turn as the pin are applied once that tab is the prompt target', async () => {
  await mount(null);
  // Pinning and the request share one batch: the next render already has the tab as the prompt target.
  await act(async () => {
    studio.intentPorts!.setExplicit!('c', ['1:2'], { at: { x: 1, y: 2 } });
    root.render(<Probe canvas={tab} />);
  });
  expect(studio.chips.setExplicit).toHaveBeenCalledExactlyOnceWith(['1:2'], { at: { x: 1, y: 2 } });
  await mount(null);
  await mount(tab);
  expect(studio.chips.setExplicit).toHaveBeenCalledOnce();
});

test('explicit chips for a tab that did not become the prompt target are dropped, not applied later', async () => {
  const other: CanvasWorkspaceTab = { ...tab, id: 'other' };
  await mount(other);
  await act(async () => studio.intentPorts!.setExplicit!('c', ['1:2'], null));
  expect(studio.chips.setExplicit).not.toHaveBeenCalled();
  await mount(tab);
  expect(studio.chips.setExplicit).not.toHaveBeenCalled();
});
