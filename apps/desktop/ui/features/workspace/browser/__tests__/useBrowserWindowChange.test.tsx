import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { BrowserWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { registerTaskBrowserOwner } from '../runtime/taskPageRetention.js';
import { useBrowserTabCommands } from '../useBrowserTabCommands.js';

type WindowChangeHandler = (label: string, detached: boolean, page?: { url: string; title: string }) => void;

const mocks = vi.hoisted(() => ({
  windowChange: null as null | WindowChangeHandler,
  browserClose: vi.fn().mockResolvedValue(undefined),
  browserRelease: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../platform/tauri/browser.js', () => ({
  browserAgentTabs: vi.fn().mockResolvedValue([]),
  browserClose: mocks.browserClose,
  browserRelease: mocks.browserRelease,
  onAgentBrowserTabClosed: vi.fn(() => Promise.resolve(() => {})),
  onAgentBrowserTabOpened: vi.fn(() => Promise.resolve(() => {})),
  onAgentBrowserTabReleased: vi.fn(() => Promise.resolve(() => {})),
  onBrowserCloseRetry: vi.fn(() => Promise.resolve(() => {})),
  onBrowserWindowChange: vi.fn((handler: WindowChangeHandler) => {
    mocks.windowChange = handler;
    return Promise.resolve(() => {});
  }),
}));

const chat = { id: 'chat-1', kind: 'chat', title: 'Chat' } as WorkspaceTab;
const startTab: BrowserWorkspaceTab = {
  id: 'browser-1',
  kind: 'browser',
  title: 'New tab',
  url: '',
  webviewLabel: 'browser-1',
};
const bgTab: BrowserWorkspaceTab = {
  id: 'browser-bg',
  kind: 'browser',
  title: 'Old',
  url: 'https://old.test',
  webviewLabel: 'browser-bg',
  detached: true,
};

let host: HTMLDivElement;
let root: Root;
let seenTabs: WorkspaceTabsState;
const byThread: { current: Record<string, WorkspaceTabsState> } = { current: {} };

function Harness({ shownSplitTabId = null }: { shownSplitTabId?: string | null }): null {
  const [tabs, setTabs] = useState<WorkspaceTabsState>({ tabs: [chat, startTab], activeId: chat.id });
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  seenTabs = tabs;
  useBrowserTabCommands({
    activeThreadId: 'thread-a',
    setRouteDirect: () => undefined,
    setWorkspaceRailVisibility: () => undefined,
    setWorkspaceSplit: () => undefined,
    setWorkspaceTabs: setTabs,
    workspaceTabsRef: tabsRef,
    workspaceTabsByThreadRef: byThread,
    shownSplitTabId,
  });
  return null;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  root = createRoot(host);
  byThread.current = { 'thread-b': { tabs: [bgTab], activeId: '' } };
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
});

test('a shown tab detached from the start page adopts the popout url and title on return without releasing', async () => {
  await act(async () => root.render(<Harness shownSplitTabId="browser-1" />));
  await act(async () => mocks.windowChange?.('browser-1', true));
  await act(async () => mocks.windowChange?.('browser-1', false, { url: 'https://example.com', title: 'Example' }));

  expect(seenTabs.tabs[1]).toMatchObject({
    id: 'browser-1',
    detached: false,
    url: 'https://example.com',
    title: 'Example',
  });
  expect(mocks.browserRelease).not.toHaveBeenCalled();
});

test('an off-screen tab updates its saved address on return and releases its hidden native page', async () => {
  await act(async () => root.render(<Harness shownSplitTabId={null} />));
  await act(async () => mocks.windowChange?.('browser-1', true));
  await act(async () => mocks.windowChange?.('browser-1', false, { url: 'https://example.com', title: 'Example' }));

  expect(seenTabs.tabs[1]).toMatchObject({
    id: 'browser-1',
    detached: false,
    url: 'https://example.com',
    title: 'Example',
  });
  expect(mocks.browserRelease).toHaveBeenCalledWith('browser-1');
  expect(mocks.browserClose).not.toHaveBeenCalled();
});

test('a returning background-thread or Task browser page is never closed as an orphan', async () => {
  const unregister = registerTaskBrowserOwner((label) => label === 'browser-task');
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => mocks.windowChange?.('browser-task', false, { url: 'https://task.test', title: 'Task' }));
    expect(mocks.browserClose).not.toHaveBeenCalled();

    await act(async () => mocks.windowChange?.('browser-bg', false, { url: 'https://new.test', title: 'New' }));
    expect(mocks.browserClose).not.toHaveBeenCalled();
    expect(byThread.current['thread-b']?.tabs[0]).toMatchObject({
      detached: false,
      url: 'https://new.test',
      title: 'New',
    });
    expect(mocks.browserRelease).toHaveBeenCalledWith('browser-bg');
  } finally {
    unregister();
  }
});
