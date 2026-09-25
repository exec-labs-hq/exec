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
