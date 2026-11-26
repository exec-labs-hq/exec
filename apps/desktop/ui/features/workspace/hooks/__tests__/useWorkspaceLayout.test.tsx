import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useWorkspaceLayout, type WorkspaceLayoutRuntime } from '../useWorkspaceLayout.js';

let host: HTMLDivElement;
let root: Root;
let latest: WorkspaceLayoutRuntime;
let listeners: Array<(event: MediaQueryListEvent) => void>;
let matchesNarrow: boolean;

function Probe(): null {
  latest = useWorkspaceLayout({
    hasActiveThread: true,
    isLive: true,
    workspaceTabs: { tabs: [], activeId: '' },
  });
  return null;
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  listeners = [];
  matchesNarrow = false;
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query === '(width < 980px)' ? matchesNarrow : false,
    media: query,
    onchange: null,
    addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
      listeners.push(cb);
    },
    removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
      listeners = listeners.filter((item) => item !== cb);
    },
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

test('suppresses showRight and canShowRight below 980px while preserving filesPanelOpen when widened back', async () => {
  await act(async () => root.render(<Probe />));
  expect(latest.workspaceRailVisibility.filesPanelOpen).toBe(true);
  expect(latest.canShowRight).toBe(true);
  expect(latest.showRight).toBe(true);

  matchesNarrow = true;
  await act(async () => {
    listeners.forEach((cb) => cb({ matches: true } as MediaQueryListEvent));
  });
  expect(latest.canShowRight).toBe(false);
  expect(latest.showRight).toBe(false);
  expect(latest.workspaceRailVisibility.filesPanelOpen).toBe(true);

  matchesNarrow = false;
  await act(async () => {
    listeners.forEach((cb) => cb({ matches: false } as MediaQueryListEvent));
  });
  expect(latest.canShowRight).toBe(true);
  expect(latest.showRight).toBe(true);

  await act(async () => root.unmount());
  expect(listeners).toHaveLength(0);
});
