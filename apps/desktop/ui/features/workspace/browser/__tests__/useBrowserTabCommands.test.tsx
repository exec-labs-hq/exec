import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { BrowserWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { useBrowserTabCommands } from '../useBrowserTabCommands.js';

const mocks = vi.hoisted(() => ({
  windowChange: null as null | ((label: string, detached: boolean) => void),
  agentOpened: null as null | ((tab: { tabId: string; label: string; url: string; owner?: object }) => void),
  agentClosed: null as null | ((label: string) => void),
  agentReleased: null as null | ((label: string) => void),
  closeRetry: null as null | ((outcome: { label: string; owner: string; state: string }) => void),
  openedDuringRegistration: null as null | { tabId: string; label: string; url: string },
  openedRegistration: null as null | Promise<void>,
  closedRegistration: null as null | Promise<() => void>,
  releasedRegistration: null as null | Promise<() => void>,
  agentTabs: vi.fn().mockResolvedValue([]),
  browserClose: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../platform/tauri/browser.js', () => ({
  browserClose: mocks.browserClose, browserRelease: vi.fn().mockResolvedValue(undefined),
  onAgentBrowserTabOpened: vi.fn((handler: (tab: { tabId: string; label: string; url: string; owner?: object }) => void) => {
    if (mocks.openedDuringRegistration) handler(mocks.openedDuringRegistration);
    const register = (): (() => void) => {
      mocks.agentOpened = handler;
      return () => {
        if (mocks.agentOpened === handler) mocks.agentOpened = null;
      };
    };
    return mocks.openedRegistration?.then(register) ?? Promise.resolve(register());
  }),
  onAgentBrowserTabClosed: vi.fn((handler: (label: string) => void) => {
    if (mocks.closedRegistration) {
      return mocks.closedRegistration.then((stop) => {
        mocks.agentClosed = handler;
        return stop;
      });
    }
    mocks.agentClosed = handler;
    return Promise.resolve(() => {});
  }),
  onAgentBrowserTabReleased: vi.fn((handler: (label: string) => void) => {
    if (mocks.releasedRegistration) {
      return mocks.releasedRegistration.then((stop) => {
        mocks.agentReleased = handler;
        return stop;
      });
    }
    mocks.agentReleased = handler;
    return Promise.resolve(() => {});
  }),
  onBrowserCloseRetry: vi.fn((handler: (outcome: { label: string; owner: string; state: string }) => void) => {
    mocks.closeRetry = handler;
    return Promise.resolve(() => {});
  }),
  browserAgentTabs: mocks.agentTabs,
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
  create: (() => string) | null;
  openUrl: ((url: string) => string) | null;
} = { tabs: null, railCalls: 0, splitCalls: 0, split: null, route: null, create: null, openUrl: null };

function Harness({
  activeThreadId = null,
  shownSplitTabId = null,
}: {
  activeThreadId?: string | null;
  shownSplitTabId?: string | null;
}): null {
  const [tabs, setTabs] = useState<WorkspaceTabsState>({ tabs: [chat, browser], activeId: chat.id });
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  seen.tabs = tabs;
  const { createBrowserTab, openBrowserUrl } = useBrowserTabCommands({
    activeThreadId,
    setRouteDirect: (route) => { seen.route = route; },
    setWorkspaceRailVisibility: () => { seen.railCalls += 1; },
    setWorkspaceSplit: (split) => { seen.splitCalls += 1; seen.split = split; },
    setWorkspaceTabs: setTabs,
    workspaceTabsRef: tabsRef,
    shownSplitTabId,
  });
  seen.create = createBrowserTab;
  seen.openUrl = openBrowserUrl;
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
  mocks.windowChange = null;
  mocks.agentOpened = null;
  mocks.agentClosed = null;
  mocks.agentReleased = null;
  mocks.closeRetry = null;
  mocks.openedDuringRegistration = null;
  mocks.openedRegistration = null;
  mocks.closedRegistration = null;
  mocks.releasedRegistration = null;
  mocks.agentTabs.mockReset().mockResolvedValue([]);
  mocks.browserClose.mockReset().mockResolvedValue(undefined);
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
  expect(browsers[2]!.url).toBe('');
  expect(seen.split).toEqual({ tabId: browsers[2]!.id, side: 'right', group: 'browser' });
  expect(seen.tabs!.activeId).toBe(chat.id);
});

const agentTab = { tabId: 'browser:agent-1', label: 'browser-agent-1', url: 'https://example.org' };

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve: (value) => resolve(value) };
}

test("an agent's tab is shown when no browser is showing", async () => {
  await act(async () => root.render(<Harness />));

  await act(async () => mocks.agentOpened?.(agentTab));

  expect(seen.tabs!.tabs.at(-1)).toMatchObject({ id: 'browser:agent-1', webviewLabel: 'browser-agent-1' });
  expect(seen.split).toEqual({ tabId: 'browser:agent-1', side: 'right', group: 'browser' });
  expect(seen.tabs!.activeId).toBe(chat.id);
});

const taskOwner = {
  threadId: 'thread-1', taskId: 'task-1', sourceConversationId: 'chat-w', runId: 'run-1', workerId: 'w-1', generation: 1,
};

test("a background Task agent's page is registered quietly: no project tab, no split, no panel reveal", async () => {
  await act(async () => root.render(<Harness />));

  await act(async () => mocks.agentOpened?.({ ...agentTab, owner: taskOwner }));
  await act(async () => mocks.agentClosed?.(agentTab.label));
  await act(async () => mocks.agentReleased?.(agentTab.label));

  expect(seen.tabs!.tabs).toEqual([chat, browser]);
  expect(seen.splitCalls).toBe(0);
  expect(seen.railCalls).toBe(0);
  expect(seen.route).toBeNull();
});

test('a Task page in the startup snapshot is never replayed into the project strip', async () => {
  mocks.agentTabs.mockResolvedValueOnce([{ ...agentTab, owner: taskOwner }]);
  await act(async () => root.render(<Harness />));
  await act(async () => { await Promise.resolve(); });

  expect(seen.tabs!.tabs).toEqual([chat, browser]);
  expect(seen.splitCalls).toBe(0);
});

test('openBrowserUrl creates a browser tab with the target url and places it in split', async () => {
  await act(async () => root.render(<Harness />));

  await act(async () => {
    seen.openUrl?.('https://example.org/docs');
  });

  const created = seen.tabs!.tabs.find((tab) => tab.kind === 'browser' && tab.url === 'https://example.org/docs');
  expect(created).toBeDefined();
  expect(seen.split).toEqual({ tabId: created!.id, side: 'right', group: 'browser' });
  expect(seen.tabs!.activeId).toBe(chat.id);
});

test('openBrowserUrl focuses existing tab if the url is already open', async () => {
  await act(async () => root.render(<Harness />));

  await act(async () => {
    seen.openUrl?.('https://example.com');
  });

  expect(seen.split).toEqual({ tabId: browser.id, side: 'right', group: 'browser' });
  expect(seen.tabs!.activeId).toBe(chat.id);
});

test('startup reconciles agent tabs that opened before event listeners registered', async () => {
  mocks.agentTabs.mockResolvedValueOnce([agentTab]);

  await act(async () => root.render(<Harness />));

  expect(mocks.agentTabs).toHaveBeenCalledTimes(1);
  expect(seen.tabs!.tabs.at(-1)).toMatchObject({
    id: agentTab.tabId,
    webviewLabel: agentTab.label,
    agentOwned: true,
  });
});

test('an active-thread change keeps the listener live while a native tab opens', async () => {
  const secondRegistration = deferred<void>();
  mocks.agentTabs.mockResolvedValueOnce([]).mockResolvedValueOnce([agentTab]);

  await act(async () => root.render(<Harness activeThreadId="thread-one" />));
  expect(mocks.agentTabs).toHaveBeenCalledTimes(1);

  // The old implementation unlistened here and waited for the new listener.
  // Keep its second registration unresolved to make that gap deterministic.
  mocks.openedRegistration = secondRegistration.promise;
  await act(async () => root.render(<Harness activeThreadId="thread-two" />));
  await act(async () => mocks.agentOpened?.(agentTab));
  secondRegistration.resolve(undefined);
  await act(async () => { await Promise.resolve(); });

  expect(mocks.agentTabs).toHaveBeenCalledTimes(1);
  expect(seen.tabs!.tabs).toContainEqual(expect.objectContaining({
    id: agentTab.tabId,
    webviewLabel: agentTab.label,
    agentOwned: true,
  }));
});

test.each(['closed', 'released'] as const)(
  'startup snapshot clears ownership when a %s event is missed during listener registration',
  async (terminalEvent) => {
    const listenerRegistration = deferred<() => void>();
    const activeAgentTab = { tabId: 'browser:agent-2', label: 'browser-agent-2', url: 'https://exec.com' };
    mocks.openedDuringRegistration = agentTab;
    mocks.agentTabs.mockResolvedValueOnce([activeAgentTab]);
    if (terminalEvent === 'closed') mocks.closedRegistration = listenerRegistration.promise;
    else mocks.releasedRegistration = listenerRegistration.promise;

    await act(async () => {
      root.render(<Harness shownSplitTabId="browser-1" />);
      await Promise.resolve();
    });

    // A terminal native event now happens before its listener is live. Its
    // authoritative snapshot omits the opened label but retains another lease.
    expect(terminalEvent === 'closed' ? mocks.agentClosed : mocks.agentReleased).toBeNull();
    expect(seen.tabs!.tabs.find((tab) => tab.kind === 'browser' && tab.webviewLabel === agentTab.label))
      .toMatchObject({ agentOwned: true });

    await act(async () => {
      listenerRegistration.resolve(() => {});
      await Promise.resolve();
      await Promise.resolve();
    });

    const staleAgentTab = seen.tabs!.tabs.find(
      (tab): tab is BrowserWorkspaceTab => tab.kind === 'browser' && tab.webviewLabel === agentTab.label,
    );
    const activeAgentTabInWorkspace = seen.tabs!.tabs.find(
      (tab): tab is BrowserWorkspaceTab => tab.kind === 'browser' && tab.webviewLabel === activeAgentTab.label,
    );
    expect(staleAgentTab).not.toHaveProperty('agentOwned');
    expect(activeAgentTabInWorkspace?.agentOwned).toBe(true);
    expect(seen.tabs!.tabs).toContainEqual(browser);
  },
);

test('an agent tab joins the strip in the background while a browser is showing', async () => {
  await act(async () => root.render(<Harness shownSplitTabId="browser-1" />));

  await act(async () => mocks.agentOpened?.(agentTab));
  await act(async () => mocks.agentOpened?.(agentTab));

  expect(seen.tabs!.tabs.map((tab) => tab.id)).toEqual(['chat-1', 'browser-1', 'browser:agent-1']);
  expect(seen.splitCalls).toBe(0);
  expect(seen.railCalls).toBe(0);
  expect(seen.tabs!.activeId).toBe(chat.id);
});

test('an agent tab whose label does not match its id is refused', async () => {
  await act(async () => root.render(<Harness />));

  await act(async () => mocks.agentOpened?.({ ...agentTab, label: 'browser-1' }));

  expect(seen.tabs!.tabs).toEqual([chat, browser]);
});

test('an agent closing its tab removes it from the strip', async () => {
  await act(async () => root.render(<Harness shownSplitTabId="browser-1" />));
  await act(async () => mocks.agentOpened?.(agentTab));

  await act(async () => mocks.agentClosed?.('browser-agent-1'));

  expect(seen.tabs!.tabs).toEqual([chat, browser]);
  expect(mocks.browserClose).not.toHaveBeenCalled();
});

test('a successful native retry closes the still-retained browser tab', async () => {
  await act(async () => root.render(<Harness shownSplitTabId="browser-1" />));
  await act(async () => mocks.agentOpened?.(agentTab));

  expect(seen.tabs!.tabs).toContainEqual(expect.objectContaining({ webviewLabel: agentTab.label }));
  await act(async () => mocks.closeRetry?.({
    label: agentTab.label,
    owner: 'tab-close',
    state: 'released',
  }));

  expect(seen.tabs!.tabs).toEqual([chat, browser]);
});

test.each(['immediately', 'after a native retry'] as const)(
  'ending a background agent lease keeps the person tab when native cleanup succeeds %s',
  async (cleanup) => {
  const activeAgentTab = { tabId: 'browser:agent-2', label: 'browser-agent-2', url: 'https://exec.com' };
  await act(async () => root.render(<Harness shownSplitTabId="browser-1" />));
  await act(async () => mocks.agentOpened?.(agentTab));
  await act(async () => mocks.agentOpened?.(activeAgentTab));

  await act(async () => mocks.agentReleased?.(agentTab.label));
  if (cleanup === 'after a native retry') {
    await act(async () => mocks.closeRetry?.({
      label: agentTab.label,
      owner: 'page-release',
      state: 'released',
    }));
  }

  const released = seen.tabs!.tabs.find(
    (tab): tab is BrowserWorkspaceTab => tab.kind === 'browser' && tab.webviewLabel === agentTab.label,
  );
  const active = seen.tabs!.tabs.find(
    (tab): tab is BrowserWorkspaceTab => tab.kind === 'browser' && tab.webviewLabel === activeAgentTab.label,
  );
  expect(released?.agentOwned).toBeUndefined();
  expect(active?.agentOwned).toBe(true);
  expect(seen.tabs!.tabs).toContainEqual(browser);
  expect(released).toMatchObject({ id: agentTab.tabId, webviewLabel: agentTab.label });
  // Session release is the native page-release retry owner. Issuing a generic
  // browser close here would supersede it and make a retry remove the person's tab.
  expect(mocks.browserClose).not.toHaveBeenCalledWith(agentTab.label);
  expect(mocks.browserClose).not.toHaveBeenCalledWith(activeAgentTab.label);
  },
);

test('a release delivered before open applies only to that released agent page', async () => {
  const activeAgentTab = { tabId: 'browser:agent-2', label: 'browser-agent-2', url: 'https://exec.com' };
  await act(async () => root.render(<Harness shownSplitTabId="browser-1" />));

  await act(async () => mocks.agentReleased?.(agentTab.label));
  await act(async () => mocks.agentOpened?.(agentTab));
  await act(async () => mocks.agentOpened?.(activeAgentTab));

  const released = seen.tabs!.tabs.find(
    (tab): tab is BrowserWorkspaceTab => tab.kind === 'browser' && tab.webviewLabel === agentTab.label,
  );
  const active = seen.tabs!.tabs.find(
    (tab): tab is BrowserWorkspaceTab => tab.kind === 'browser' && tab.webviewLabel === activeAgentTab.label,
  );
  expect(released?.agentOwned).toBeUndefined();
  expect(active?.agentOwned).toBe(true);
});
