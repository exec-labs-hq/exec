import { act } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  Harness, native, original, project, root, setInitial, setSplit, state,
} from './support/canvas-tab-commands-harness.js';

const bus = vi.hoisted(() => ({ handlers: new Map<string, (payload: any) => void>() }));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: (payload: unknown) => void) => {
    bus.handlers.set(name, handler);
    return () => bus.handlers.delete(name);
  }),
}));

const emit = (payload: { projectId: string; slug: string; threadId: string }) =>
  act(async () => { bus.handlers.get('studio://agent-opened')!(payload); });
const canvases = () => state.tabs.filter((tab) => tab.kind === 'canvas');

beforeEach(() => bus.handlers.clear());

test('an agent-opened canvas for the active thread opens in the right canvas split, once', async () => {
  native.list.mockResolvedValue({ projects: [project('hero')] });
  await act(async () => root.render(<Harness />));
  await emit({ projectId: 'cp_hero', slug: 'hero', threadId: 'thread' });
  await emit({ projectId: 'cp_hero', slug: 'hero', threadId: 'thread' });
  expect(canvases()).toHaveLength(1);
  expect(setSplit).toHaveBeenCalledTimes(1);
  expect(setSplit).toHaveBeenCalledWith({ tabId: canvases()[0]!.id, side: 'right', group: 'canvas' });
});

test('another thread\'s canvas is ignored', async () => {
  await act(async () => root.render(<Harness />));
  await emit({ projectId: 'cp_hero', slug: 'hero', threadId: 'other-thread' });
  expect(native.list).not.toHaveBeenCalled();
  expect(canvases()).toHaveLength(0);
});

test('a canvas that already has a tab is not re-opened or re-split', async () => {
  setInitial({ tabs: [original], activeId: original.id });
  await act(async () => root.render(<Harness />));
  setSplit.mockClear(); // mounting on a selected canvas tab already places it
  await emit({ projectId: 'cp_existing', slug: 'existing', threadId: 'thread' });
  expect(native.list).not.toHaveBeenCalled();
  expect(setSplit).not.toHaveBeenCalled();
});

test('the listener is released on unmount', async () => {
  await act(async () => root.render(<Harness />));
  expect(bus.handlers.has('studio://agent-opened')).toBe(true);
  await act(async () => root.render(null));
  expect(bus.handlers.has('studio://agent-opened')).toBe(false);
});
