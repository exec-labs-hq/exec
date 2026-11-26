import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { stubMeasuredHole } from './holeLayout.js';

import type { BrowserWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { BrowserView } from '../BrowserView.js';
import { setLogTransportForTests, type ForwardedEvent } from '../../../../platform/logging/transport.js';

const mocks = vi.hoisted(() => ({
  browserCreate: vi.fn().mockResolvedValue(undefined),
  browserDetach: vi.fn().mockResolvedValue(undefined),
  browserRelease: vi.fn().mockResolvedValue(undefined),
  browserReload: vi.fn().mockResolvedValue(undefined),
  browserReattach: vi.fn().mockResolvedValue(undefined),
  browserSetVisible: vi.fn().mockResolvedValue(undefined),
  closeRetry: null as null | ((outcome: { label: string; owner: string; state: string; attempt: number }) => void),
}));

vi.mock('../../../../platform/tauri/browser.js', () => ({
  browserCreate: mocks.browserCreate,
  browserDetach: mocks.browserDetach,
  browserRelease: mocks.browserRelease,
  browserReattach: mocks.browserReattach,
  browserSetVisible: mocks.browserSetVisible,
  browserSetFrozen: vi.fn().mockResolvedValue(undefined),
  browserSnapshot: vi.fn().mockResolvedValue(''),
  browserSetBounds: vi.fn().mockResolvedValue(undefined),
  onBrowserState: vi.fn().mockResolvedValue(() => {}),
  onBrowserCloseRetry: vi.fn((handler: (outcome: { label: string; owner: string; state: string; attempt: number }) => void) => {
    mocks.closeRetry = handler;
    return Promise.resolve(() => {});
  }),
  browserEval: vi.fn().mockResolvedValue('ok'),
  browserOpenDevTools: vi.fn().mockResolvedValue(undefined),
  browserNavigate: vi.fn().mockResolvedValue(undefined),
  browserBack: vi.fn().mockResolvedValue(undefined),
  browserForward: vi.fn().mockResolvedValue(undefined),
  browserReload: mocks.browserReload,
}));

const tab: BrowserWorkspaceTab = {
  id: 'browser-1',
  kind: 'browser',
  title: 'Example',
  url: 'https://example.com',
  webviewLabel: 'browser-1',
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  stubMeasuredHole();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
  mocks.browserReload.mockResolvedValue(undefined);
  mocks.closeRetry = null;
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

test('moving to a separate window moves the page and keeps the tab', async () => {
  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });

  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Move to separate window"]')?.click();
  });

  expect(mocks.browserDetach).toHaveBeenCalledWith('browser-1', 'https://example.com');
});

test('a detached tab keeps its pane with a way back, and never binds a webview here', async () => {
  await act(async () => {
    root.render(<BrowserView tab={{ ...tab, detached: true }} />);
  });

  expect(mocks.browserCreate).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Open in a separate window');

  const bringBack = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Bring back here'));
  await act(async () => {
    bringBack?.click();
  });

  expect(mocks.browserReattach).toHaveBeenCalledWith('browser-1');
});

/** Unmount the pane, then let the task run in which it gives up its page. */
async function leavePane(): Promise<void> {
  await act(async () => root.render(<div />));
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

const newTab: BrowserWorkspaceTab = { ...tab, title: 'New tab', url: '' };

async function goTo(address: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, address);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

test('a new tab shows the start page and opens no page until it goes somewhere', async () => {
  await act(async () => {
    root.render(<BrowserView tab={newTab} />);
  });

  expect(host.textContent).toContain('Browse, research, and build');
  expect(mocks.browserCreate).not.toHaveBeenCalled();

  await goTo('github.com');

  expect(mocks.browserCreate).toHaveBeenCalledTimes(1);
  expect(mocks.browserCreate).toHaveBeenCalledWith('browser-1', 'github.com', expect.any(Object));
  expect(host.textContent).not.toContain('Browse, research, and build');
});

test('a first address that cannot open keeps the start page to try again', async () => {
  mocks.browserCreate.mockRejectedValueOnce(new Error('That address is not valid.'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await act(async () => {
    root.render(<BrowserView tab={newTab} />);
  });

  await goTo('not a url');

  expect(host.textContent).toContain('Browse, research, and build');
});

test.each([
  ['persisted', tab],
  ['agent', { ...tab, agentOwned: true }],
] as const)('a failed native child creation resets a %s page so reload recreates it', async (_kind, failedTab) => {
  mocks.browserCreate.mockRejectedValueOnce(new Error('WebKit could not add the child.'));
  vi.spyOn(console, 'error').mockImplementation(() => {});

  await act(async () => {
    root.render(<BrowserView tab={failedTab} />);
  });

  expect(host.textContent).toContain('Browse, research, and build');

  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Reload"]')?.click();
  });

  expect(mocks.browserCreate).toHaveBeenCalledTimes(2);
  expect(mocks.browserCreate).toHaveBeenLastCalledWith(failedTab.webviewLabel, failedTab.url, expect.any(Object));
});

// An agent's tab arrives with its address, so it mounts this way too.
test('a tab with an address opens its page right away', async () => {
  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });

  expect(mocks.browserCreate).toHaveBeenCalledWith('browser-1', 'https://example.com', expect.any(Object));
  expect(host.textContent).not.toContain('Browse, research, and build');
});

test('a released reload retry recreates the mounted browser page', async () => {
  mocks.browserReload.mockRejectedValueOnce(new Error('WebKit close failed.'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });

  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Reload"]')?.click();
  });
  await act(async () => {
    mocks.closeRetry?.({ label: tab.webviewLabel, owner: 'reload', state: 'released', attempt: 2 });
  });

  expect(mocks.browserCreate).toHaveBeenCalledTimes(2);
  expect(mocks.browserCreate).toHaveBeenLastCalledWith(tab.webviewLabel, tab.url, expect.any(Object));
});

test('a failed profile reopen resets the page so reload recreates the missing label', async () => {
  mocks.browserReload.mockRejectedValueOnce(new Error('WebKit could not add the child.'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });

  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Reload"]')?.click();
  });

  expect(host.textContent).toContain('Browse, research, and build');
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Reload"]')?.click();
  });

  expect(mocks.browserCreate).toHaveBeenCalledTimes(2);
  expect(mocks.browserCreate).toHaveBeenLastCalledWith(tab.webviewLabel, tab.url, expect.any(Object));
});

test('an inactive browser pane releases its native page and restores its saved address', async () => {
  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });

  await leavePane();

  expect(mocks.browserRelease).toHaveBeenCalledWith(tab.webviewLabel);

  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });

  expect(mocks.browserCreate).toHaveBeenLastCalledWith(
    tab.webviewLabel,
    tab.url,
    expect.any(Object),
  );
});

test('a failed native page release does not emit a duplicate browser error log while native cleanup retries', async () => {
  const reported: ForwardedEvent[] = [];
  const restore = setLogTransportForTests((event) => reported.push(event));
  mocks.browserRelease.mockRejectedValueOnce(new Error('WebKit refused to close'));
  await act(async () => { root.render(<BrowserView tab={tab} />); });
  await leavePane();
  expect(mocks.browserRelease).toHaveBeenCalledWith(tab.webviewLabel);
  expect(reported).toEqual([]);
  restore();
});

test('a pane released before creation completes never leaves a hidden native page behind', async () => {
  let finishCreate: (() => void) | undefined;
  mocks.browserCreate.mockImplementationOnce(() => new Promise<void>((resolve) => {
    finishCreate = resolve;
  }));

  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });
  await leavePane();
  await act(async () => {
    finishCreate?.();
  });

  expect(mocks.browserRelease).toHaveBeenCalledTimes(2);
  expect(mocks.browserRelease).toHaveBeenLastCalledWith(tab.webviewLabel);
  expect(mocks.browserSetVisible).not.toHaveBeenCalledWith(tab.webviewLabel, true);
});

test('an agent-owned pane stays hidden while its bounded native lease is active', async () => {
  await act(async () => {
    root.render(<BrowserView tab={{ ...tab, agentOwned: true }} />);
  });
  await leavePane();

  expect(mocks.browserRelease).not.toHaveBeenCalled();
  expect(mocks.browserSetVisible).toHaveBeenLastCalledWith(tab.webviewLabel, false);
});

test('an ended agent lease releases its page when the pane later unmounts', async () => {
  await act(async () => {
    root.render(<BrowserView tab={{ ...tab, agentOwned: true }} />);
  });
  // This prop change models the session-ended ownership event in the workspace.
  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });
  expect(mocks.browserSetVisible).toHaveBeenLastCalledWith(tab.webviewLabel, true);
  await leavePane();

  expect(mocks.browserRelease).toHaveBeenLastCalledWith(tab.webviewLabel);
});

test('the start page offers no page-only tools', async () => {
  await act(async () => {
    root.render(<BrowserView tab={newTab} />);
  });

  expect(host.querySelector('button[aria-label="Move to separate window"]')).toBeNull();
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Open Developer Tools"]')!.click();
    host.querySelector<HTMLButtonElement>('button[aria-label="Grab page element"]')!.click();
  });
  expect(host.querySelector('button[aria-label="Grab page element"]')!.getAttribute('aria-pressed')).toBe('false');
});

test('a Task page keeps its native page when the pane goes, and a closed one says so instead of reopening', async () => {
  await act(async () => root.render(<BrowserView tab={tab} taskPage />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(mocks.browserCreate).toHaveBeenCalledWith('browser-1', 'https://example.com', expect.any(Object), { task: true });
  await act(async () => root.render(<></>));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(mocks.browserRelease).not.toHaveBeenCalled();

  mocks.browserCreate.mockClear();
  mocks.browserCreate.mockRejectedValueOnce(new Error('That browser tab is no longer open.'));
  await act(async () => root.render(<BrowserView tab={tab} taskPage />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

  expect(host.textContent).toContain('This page closed. Open it again from the Task');
  expect(host.textContent).not.toContain('Search or enter address');
  expect(mocks.browserCreate).toHaveBeenCalledTimes(1);
});
