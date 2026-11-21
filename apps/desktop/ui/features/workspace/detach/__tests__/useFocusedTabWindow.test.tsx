import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';

const native = vi.hoisted(() => ({ handlers: new Map<string, (payload: { tabId: string }) => void>() }));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: (payload: { tabId: string }) => void) => {
    native.handlers.set(name, handler);
    return () => native.handlers.delete(name);
  }),
}));

import { chatInTabWindow, useFocusedTabWindow } from '../useFocusedTabWindow.js';

const chat = (extra: object = {}) => ({
  id: 'c1', kind: 'chat', title: 'Chat', sessionId: 's1', harnessId: 'h', selectedModelId: null, threadId: 't1',
  detachedWindow: 'tab-aaaaaaaaaaaa', ...extra,
}) as unknown as WorkspaceTab;
const anyProject = () => true;

let host: HTMLDivElement;
let root: Root;
let seen: string | null;
function Probe() { seen = useFocusedTabWindow(); return null; }

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  native.handlers.clear();
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});
afterEach(async () => act(async () => root.unmount()));

test('the last tab window focused is remembered until the person is back in this window', () => {
  expect(seen).toBeNull();
  act(() => native.handlers.get('studio://popout-focused')!({ tabId: 'tab-aaaaaaaaaaaa' }));
  expect(seen).toBe('tab-aaaaaaaaaaaa');
  act(() => { window.dispatchEvent(new Event('focus')); });
  expect(seen).toBeNull();
});

test('stops listening when the console goes away', async () => {
  await act(async () => root.unmount());
  expect(native.handlers.size).toBe(0);
  root = createRoot(host);
});

test('voice follows the chat in the focused window', () => {
  expect(chatInTabWindow('tab-aaaaaaaaaaaa', [chat()], anyProject)?.sessionId).toBe('s1');
});

test.each([
  ['no window is focused', null, [chat()], anyProject],
  ['the window holds no tab any more', 'tab-bbbbbbbbbbbb', [chat()], anyProject],
  ['the window holds something other than a chat', 'tab-aaaaaaaaaaaa', [chat({ kind: 'terminal' })], anyProject],
  ['the chat has no conversation yet', 'tab-aaaaaaaaaaaa', [chat({ sessionId: null })], anyProject],
  ['the chat belongs to another project', 'tab-aaaaaaaaaaaa', [chat()], () => false],
])('voice stays with the open chat when %s', (_name, key, tabs, inProject) => {
  expect(chatInTabWindow(key as string | null, tabs as WorkspaceTab[], inProject as () => boolean)).toBeNull();
});
