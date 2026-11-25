import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../../components/toast.js';
import { stubMeasuredHole } from './holeLayout.js';

import { StandaloneBrowserApp } from '../StandaloneBrowserApp.js';

const mocks = vi.hoisted(() => ({
  browserReattach: vi.fn().mockResolvedValue(undefined),
  browserCreate: vi.fn().mockResolvedValue(undefined),
  browserRelease: vi.fn().mockResolvedValue(undefined),
  isWindowFullscreen: vi.fn().mockResolvedValue(false),
  onWindowResized: vi.fn().mockResolvedValue(() => {}),
  startWindowDragging: vi.fn().mockResolvedValue(undefined),
  toggleWindowMaximize: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../platform/tauri/browser.js', () => ({
  browserReattach: mocks.browserReattach,
  browserCreate: mocks.browserCreate,
  browserRelease: mocks.browserRelease,
  browserSetVisible: vi.fn().mockResolvedValue(undefined),
  browserSetFrozen: vi.fn().mockResolvedValue(undefined),
  browserSnapshot: vi.fn().mockResolvedValue(''),
  browserSetBounds: vi.fn().mockResolvedValue(undefined),
  onBrowserState: vi.fn().mockResolvedValue(() => {}),
  onBrowserCloseRetry: vi.fn().mockResolvedValue(() => {}),
  browserEval: vi.fn().mockResolvedValue('ok'),
  browserOpenDevTools: vi.fn().mockResolvedValue(undefined),
  browserDetach: vi.fn().mockResolvedValue(undefined),
  browserNavigate: vi.fn().mockResolvedValue(undefined),
  browserBack: vi.fn().mockResolvedValue(undefined),
  browserForward: vi.fn().mockResolvedValue(undefined),
  browserReload: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../platform/tauri/window.js', () => ({
  isWindowFullscreen: mocks.isWindowFullscreen,
  onWindowResized: mocks.onWindowResized,
  startWindowDragging: mocks.startWindowDragging,
  toggleWindowMaximize: mocks.toggleWindowMaximize,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  stubMeasuredHole();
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

test('renders standalone browser with matching Exec Console top bar and return button', async () => {
  await act(async () => {
    root.render(<StandaloneBrowserApp webviewLabel="browser-1" initialUrl="https://example.com" />);
  });

  // Verify top bar header has win-nav class and traffic-light clearance
  const header = host.querySelector('header');
  expect(header).not.toBeNull();
  expect(header?.className).toContain('win-nav');
  expect(header?.className).toContain('pl-[80px]');
  expect(header?.textContent).toContain('Exec Browser');

  const returnButton = host.querySelector<HTMLButtonElement>('button[aria-label="Return to workspace"]');
  expect(returnButton).not.toBeNull();

  // Returning hands the same page back to its workspace tab; the shell moves
  // it and closes this window.
  await act(async () => {
    returnButton?.click();
  });
  await vi.waitFor(() => {
    expect(mocks.browserReattach).toHaveBeenCalledWith('browser-1');
  });
});

test('adopts the workspace tab webview instead of creating a new page', async () => {
  await act(async () => {
    root.render(<StandaloneBrowserApp webviewLabel="browser-1" initialUrl="https://example.com" />);
  });

  expect(mocks.browserCreate).toHaveBeenCalledWith('browser-1', 'https://example.com', expect.any(Object));
});

test('the page is pinned to the window, whatever width the console grid columns add up to', async () => {
  await act(async () => {
    root.render(<StandaloneBrowserApp webviewLabel="browser-1" initialUrl="https://example.com" />);
  });

  // #root is `260px | 1fr | 300px`, wider than a narrow window; a fixed page ignores those tracks.
  const classes = host.querySelector('main')?.className.split(' ');
  expect(classes).toContain('fixed');
  expect(classes).toContain('inset-0');
});

test('projects ErrorNotice toast without duplicate toast when browserReattach rejects', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.browserReattach.mockRejectedValueOnce(new Error('reattach failed'));

  await act(async () => {
    root.render(<StandaloneBrowserApp webviewLabel="browser-1" initialUrl="https://example.com" />);
  });
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-label="Return to workspace"]')?.click();
  });
  off();

  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(toasts).toEqual([]);
  expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain("Couldn't return this tab to Exec Console");
});
