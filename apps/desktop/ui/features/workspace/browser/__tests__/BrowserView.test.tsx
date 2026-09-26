import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { BrowserWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { BrowserView } from '../BrowserView.js';

const mocks = vi.hoisted(() => ({
  browserCreate: vi.fn().mockResolvedValue(undefined),
  browserDetach: vi.fn().mockResolvedValue(undefined),
  browserReattach: vi.fn().mockResolvedValue(undefined),
  browserMcpOpenAck: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../platform/tauri/browser.js', () => ({
  browserCreate: mocks.browserCreate,
  browserDetach: mocks.browserDetach,
  browserReattach: mocks.browserReattach,
  browserMcpOpenAck: mocks.browserMcpOpenAck,
  browserSetVisible: vi.fn().mockResolvedValue(undefined),
  browserSetFrozen: vi.fn().mockResolvedValue(undefined),
  browserSnapshot: vi.fn().mockResolvedValue(''),
  browserSetBounds: vi.fn().mockResolvedValue(undefined),
  onBrowserState: vi.fn().mockResolvedValue(() => {}),
  browserEval: vi.fn().mockResolvedValue('ok'),
  browserOpenDevTools: vi.fn().mockResolvedValue(undefined),
  browserNavigate: vi.fn().mockResolvedValue(undefined),
  browserBack: vi.fn().mockResolvedValue(undefined),
  browserForward: vi.fn().mockResolvedValue(undefined),
  browserReload: vi.fn().mockResolvedValue(undefined),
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
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('moving to a separate window moves the page and keeps the tab', async () => {
  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });

  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Move to separate window"]')?.click();
  });

  expect(mocks.browserDetach).toHaveBeenCalledWith('browser-1');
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

test('a detached tab still acknowledges an agent open request', async () => {
  await act(async () => {
    root.render(<BrowserView tab={{ ...tab, detached: true, mcpOpenRequestId: 'a'.repeat(32) }} />);
  });

  expect(mocks.browserMcpOpenAck).toHaveBeenCalledWith('a'.repeat(32), 'browser-1');
});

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

test('an agent tab opens its page right away, blank', async () => {
  await act(async () => {
    root.render(<BrowserView tab={{ ...newTab, mcpOpenRequestId: 'a'.repeat(32) }} />);
  });

  expect(mocks.browserCreate).toHaveBeenCalledWith('browser-1', '', expect.any(Object));
  expect(host.textContent).not.toContain('Browse, research, and build');
});

test('a tab with an address opens its page right away', async () => {
  await act(async () => {
    root.render(<BrowserView tab={tab} />);
  });

  expect(mocks.browserCreate).toHaveBeenCalledWith('browser-1', 'https://example.com', expect.any(Object));
  expect(host.textContent).not.toContain('Browse, research, and build');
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
