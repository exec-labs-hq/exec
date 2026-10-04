import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ThreadAssistantMessage } from '../ThreadAssistantMessage.js';

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn<(url: string) => Promise<void>>(),
}));

vi.mock('../../../../../platform/tauri/window.js', () => ({
  openExternalUrl: mocks.openExternalUrl,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.openExternalUrl.mockResolvedValue(undefined);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('opens transcript Markdown links through the native external browser adapter', async () => {
  await act(async () => {
    root.render(<ThreadAssistantMessage content="[Open documentation](https://exec.example/transcript)" />);
  });

  const link = host.querySelector<HTMLAnchorElement>('a[href="https://exec.example/transcript"]');
  expect(link).not.toBeNull();
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  await act(async () => {
    link?.dispatchEvent(event);
    await Promise.resolve();
  });

  expect(event.defaultPrevented).toBe(true);
  expect(mocks.openExternalUrl).toHaveBeenCalledOnce();
  expect(mocks.openExternalUrl).toHaveBeenCalledWith('https://exec.example/transcript');
});

test('opens external links in workspace native browser when openBrowserUrl port is provided', async () => {
  const openBrowserUrl = vi.fn();
  const resolveWorkspaceFileLink = vi.fn().mockResolvedValue(null);
  const openWorkspaceFile = vi.fn();

  await act(async () => {
    root.render(
      <ThreadAssistantMessage
        content="[Open documentation](https://exec.example/transcript)"
        workspaceFileLinks={{ resolveWorkspaceFileLink, openWorkspaceFile, openBrowserUrl }}
      />,
    );
  });

  const link = host.querySelector<HTMLAnchorElement>('a[href="https://exec.example/transcript"]');
  expect(link).not.toBeNull();
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  await act(async () => {
    link?.dispatchEvent(event);
    await Promise.resolve();
  });

  expect(event.defaultPrevented).toBe(true);
  expect(openBrowserUrl).toHaveBeenCalledOnce();
  expect(openBrowserUrl).toHaveBeenCalledWith('https://exec.example/transcript');
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
});

test('renders unresolved workspace references as plain text', async () => {
  await act(async () => {
    root.render(<ThreadAssistantMessage content="[Missing file](src/missing.ts)" />);
  });

  expect(host.querySelector('a')).toBeNull();
  expect(host.textContent).toContain('Missing file');
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
});

test('opens a native-verified workspace file in its existing tab flow', async () => {
  const file = { name: 'Login.tsx', path: '/workspace/src/auth/Login.tsx', kind: 'file' as const };
  const resolveWorkspaceFileLink = vi.fn<(relativePath: string) => Promise<typeof file | null>>()
    .mockResolvedValue(file);
  const openWorkspaceFile = vi.fn();

  await act(async () => {
    root.render(
      <ThreadAssistantMessage
        content="[Open Login](src/auth/Login.tsx)"
        workspaceFileLinks={{ resolveWorkspaceFileLink, openWorkspaceFile }}
      />,
    );
    await Promise.resolve();
  });

  const link = host.querySelector<HTMLButtonElement>('button');
  expect(link).not.toBeNull();
  await act(async () => link?.click());

  expect(resolveWorkspaceFileLink).toHaveBeenCalledWith('src/auth/Login.tsx');
  expect(openWorkspaceFile).toHaveBeenCalledWith(file);
  expect(mocks.openExternalUrl).not.toHaveBeenCalled();
});
