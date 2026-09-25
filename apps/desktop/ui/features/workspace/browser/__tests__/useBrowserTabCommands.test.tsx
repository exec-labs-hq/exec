import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { BrowserWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { useBrowserTabCommands } from '../useBrowserTabCommands.js';

const mocks = vi.hoisted(() => ({
  windowChange: null as null | ((label: string, detached: boolean) => void),
  browserClose: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../platform/tauri/browser.js', () => ({
  browserClose: mocks.browserClose,
  onBrowserOpenRequest: vi.fn().mockResolvedValue(() => {}),
  onBrowserWindowChange: vi.fn((handler: (label: string, detached: boolean) => void) => {
    mocks.windowChange = handler;
    return Promise.resolve(() => {});
  }),
}));

const chat = { id: 'chat-1', kind: 'chat', title: 'Chat' } as WorkspaceTab;
const browser: BrowserWorkspaceTab = {
  id: 'browser-1',
  kind: 'browser',
  title: 'Example',
  url: 'https://example.com',
  webviewLabel: 'browser-1',
};

const seen: {
  tabs: WorkspaceTabsState | null;
  railCalls: number;
  splitCalls: number;
  split: unknown;
  route: string | null;
  create: ((openRequestId?: string) => string) | null;
} = { tabs: null, railCalls: 0, splitCalls: 0, split: null, route: null, create: null };

function Harness(): null {
  const [tabs, setTabs] = useState<WorkspaceTabsState>({ tabs: [chat, browser], activeId: chat.id });
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  seen.tabs = tabs;
  const { createBrowserTab } = useBrowserTabCommands({
    activeThreadId: null,
    setRouteDirect: (route) => { seen.route = route; },
    setWorkspaceRailVisibility: () => { seen.railCalls += 1; },
    setWorkspaceSplit: (split) => { seen.splitCalls += 1; seen.split = split; },
    setWorkspaceTabs: setTabs,
    workspaceTabsRef: tabsRef,
  });
  seen.create = createBrowserTab;
  return null;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  Object.assign(seen, { tabs: null, railCalls: 0, splitCalls: 0, split: null, route: null, create: null });
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('a round trip to a separate window restores the same tab in place', async () => {
  await act(async () => root.render(<Harness />));

  await act(async () => mocks.windowChange?.('browser-1', true));
  expect(seen.tabs?.tabs).toEqual([chat, { ...browser, detached: true }]);

  await act(async () => mocks.windowChange?.('browser-1', false));
  // Same tab, same order, same active pane; no new tab, no layout rewrite.
  expect(seen.tabs).toEqual({ tabs: [chat, { ...browser, detached: false }], activeId: chat.id });
  expect(seen.splitCalls).toBe(0);
  expect(seen.railCalls).toBe(0);
  expect(seen.route).toBe('live');
});

test('a page returning with no tab to land in is closed, not stranded', async () => {
  await act(async () => root.render(<Harness />));

  await act(async () => mocks.windowChange?.('browser-gone', false));

  expect(mocks.browserClose).toHaveBeenCalledWith('browser-gone');
  expect(seen.tabs?.tabs).toEqual([chat, browser]);
});

test('every New browser opens its own tab in the right split, keeping the left pane', async () => {
  await act(async () => root.render(<Harness />));

  let first = '';
  let second = '';
  await act(async () => { first = seen.create!(); });
  await act(async () => { second = seen.create!(); });

  const browsers = seen.tabs!.tabs.filter((tab): tab is BrowserWorkspaceTab => tab.kind === 'browser');
  expect(browsers.map((tab) => tab.webviewLabel)).toEqual(['browser-1', first, second]);
  expect(new Set([first, second, 'browser-1']).size).toBe(3);
  expect(browsers[2]!.url).toBe('https://www.google.com');
  expect(seen.split).toEqual({ tabId: browsers[2]!.id, side: 'right', group: 'browser' });
  expect(seen.tabs!.activeId).toBe(chat.id);
});

test('an agent request reuses the browser tab beside the work instead of adding one', async () => {
  await act(async () => root.render(<Harness />));

  let label = '';
  await act(async () => { label = seen.create!('request-1'); });

  expect(label).toBe('browser-1');
  expect(seen.tabs!.tabs.filter((tab) => tab.kind === 'browser')).toHaveLength(1);
  expect(seen.split).toEqual({ tabId: 'browser-1', side: 'right', group: 'browser' });
});
