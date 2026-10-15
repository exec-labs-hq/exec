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
const saveDraft = vi.fn(async (_tabId: string): Promise<'saved' | 'needs-name' | 'failed'> => 'saved');
const pinCanvas = vi.fn(); const releaseCanvasPin = vi.fn(); const requestFocus = vi.fn(); const postDraft = vi.fn();
function Probe({ canvas }: { canvas: CanvasWorkspaceTab | null }) {
  seen = useConsoleCanvasComposer({ promptCanvas: canvas, contextItems: [finding], onRemoveContextItem: removeRuntime, onContextConsumed: consumeRuntime, pinCanvas, releaseCanvasPin, requestFocus, postDraft, saveDraft });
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

test('a draft Canvas chip says it is saved when the message is sent, and sending saves it first', async () => {
  await mount({ ...tab, draft: true });
  expect(seen.contextItems[0]!.detail).toContain('saved when you send');
  expect(seen.contextItems[0]!.text).not.toContain('unsaved');
  await seen.saveBeforeSend();
  expect(saveDraft).toHaveBeenCalledExactlyOnceWith('c');
});

test('a message that cannot save its draft Canvas is not sent', async () => {
  saveDraft.mockResolvedValueOnce('failed');
  await mount({ ...tab, draft: true });
  await expect(seen.saveBeforeSend()).rejects.toThrow("Couldn't save the canvas. Try again.");
});

test('a saved Canvas, or none, needs nothing saved before sending', async () => {
  await mount(tab);
  await seen.saveBeforeSend();
  await mount(null);
  await seen.saveBeforeSend();
  expect(saveDraft).not.toHaveBeenCalled();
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
