import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { useComposerDraftRequestSlot, type ComposerDraftRequestSlot } from '../useComposerDraftRequestSlot.js';

let root: Root; let host: HTMLDivElement;
let slot: ComposerDraftRequestSlot;
function Probe({ lifetimeKey, scopedTabId }: { lifetimeKey: string; scopedTabId: string | null }) {
  slot = useComposerDraftRequestSlot({ lifetimeKey, scopedTabId });
  return null;
}
const render = (lifetimeKey = 'a', scopedTabId: string | null = 'canvas-a') => act(async () => root.render(<Probe lifetimeKey={lifetimeKey} scopedTabId={scopedTabId} />));
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('a posted request is held with an increasing id, replaced by a newer one and cleared by its own ack', async () => {
  await render();
  let first = 0; let second = 0;
  await act(async () => { first = slot.postComposerDraftRequest({ targetTabId: 'canvas-a', text: 'one: ' }); });
  expect(slot.draftRequest).toEqual({ id: first, targetTabId: 'canvas-a', text: 'one: ' });
  await act(async () => { second = slot.postComposerDraftRequest({ targetTabId: 'canvas-a', text: 'two: ' }); });
  expect(second).toBeGreaterThan(first);
  expect(slot.draftRequest!.text).toBe('two: ');
  await act(async () => slot.onDraftRequestHandled({ id: first, status: 'applied' }));
  expect(slot.draftRequest!.id).toBe(second);
  await act(async () => slot.onDraftRequestHandled({ id: second, status: 'kept' }));
  expect(slot.draftRequest).toBeNull();
});

test('a lifetime change or a different scoped target clears an unanswered request', async () => {
  await render();
  await act(async () => { slot.postComposerDraftRequest({ targetTabId: 'canvas-a', text: 'x' }); });
  await render('b');
  expect(slot.draftRequest).toBeNull();
  await act(async () => { slot.postComposerDraftRequest({ targetTabId: 'canvas-a', text: 'x' }); });
  expect(slot.draftRequest).not.toBeNull();
  await render('b', 'canvas-b');
  expect(slot.draftRequest).toBeNull();
  await render('b', null);
  await act(async () => { slot.postComposerDraftRequest({ targetTabId: 'canvas-a', text: 'y' }); });
  expect(slot.draftRequest).toBeNull();
});

