import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { McpClientConnection } from '../../../../platform/tauri/mcp-clients.js';
import { McpConnectionCard } from '../components/McpConnectionCard.js';

const api = vi.hoisted(() => ({ config: vi.fn(), copy: vi.fn() }));
vi.mock('../../../../platform/tauri/mcp-clients.js', () => ({ mcpClientConfig: api.config }));
const connection: McpClientConnection = {
  connectionId: 'connection-1', label: 'Editor', projectId: 'repo-1', threadId: 'thread-1',
  workspacePath: '/work/project', toolsets: ['browser'], allowWrite: false, allowExternal: false,
  allowPersonalMemory: false, expiresAt: 1792820000000, revokedAt: null, status: 'active', activeSessions: 0,
};
const config = '{"mcpServers":{"exec":{"args":["--connection","connection-1"]}}}';
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
let host: HTMLDivElement;
let root: Root;
const button = (label: string): HTMLButtonElement | undefined =>
  Array.from(host.querySelectorAll('button')).find((item) => item.textContent === label);
beforeEach(async () => {
  vi.resetAllMocks();
  api.config.mockResolvedValue({ config });
  api.copy.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: api.copy } });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<McpConnectionCard connection={connection} busy={false} onRevoke={async () => true} />));
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

test('offers a copy action by default and copies exactly the displayed configuration', async () => {
  expect(button('Copy configuration')).toBeDefined();
  expect(button('Copy configuration')!.disabled).toBe(true);
  await act(async () => button('Show config')!.click());
  await act(async () => button('Copy configuration')!.click());
  expect(api.copy).toHaveBeenCalledExactlyOnceWith(host.querySelector('textarea')!.value);
  expect(api.copy).toHaveBeenCalledWith(config);
  expect(button('Copied')).toBeDefined();
  const select = host.querySelector('select')!;
  await act(async () => { select.value = 'vscode'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(button('Copy configuration')!.disabled).toBe(true);
  expect(host.querySelector('textarea')).toBeNull();
});

test('retains selectable configuration and safe recovery guidance when clipboard access fails', async () => {
  api.copy.mockRejectedValue(new Error('private clipboard failure'));
  await act(async () => button('Show config')!.click());
  await act(async () => button('Copy configuration')!.click());
  expect(document.body.textContent).toContain('Select the configuration and copy it manually.');
  expect(document.body.textContent).not.toContain('private clipboard failure');
  expect(host.querySelector('textarea')!.value).toBe(config);
  expect(button('Copy configuration')!.disabled).toBe(false);
});
