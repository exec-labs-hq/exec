import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SshHostSummary } from '../../../../entities/ssh-host/public.js';
import { McpServersPanel } from '../components/McpServersPanel.js';

const mcpApi = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  reset: vi.fn(),
}));

const sshApi = vi.hoisted(() => ({
  listHosts: vi.fn(),
}));

vi.mock('../../../../platform/tauri/user-mcp-servers.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listUserMcpServers: mcpApi.list,
  saveUserMcpServer: mcpApi.save,
  removeUserMcpServer: mcpApi.remove,
  resetUserMcpServers: mcpApi.reset,
}));

vi.mock('../../../../platform/tauri/app.js', () => ({
  getLocalHostname: () => Promise.resolve('Studio-Mac'),
}));

vi.mock('../../../../platform/tauri/events.js', () => ({
  on: () => Promise.resolve(() => {}),
}));

vi.mock('../../../../platform/tauri/hosts.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listSshHosts: sshApi.listHosts,
  onSshHostsChanged: () => Promise.resolve(() => {}),
}));

const onlineRemote: SshHostSummary = {
  id: 'ssh_0123456789abcdef',
  label: 'Dev VM',
  hostname: 'dev.example.net',
  username: 'ubuntu',
  port: 22,
  authMethod: 'agent',
  state: 'connected',
};

const offlineRemote: SshHostSummary = {
  id: 'ssh_fedcba9876543210',
  label: 'Build Box',
  hostname: 'build.example.net',
  username: 'ci',
  port: 22,
  authMethod: 'agent',
  state: 'disconnected',
};

let container: HTMLDivElement;
let root: Root;

const settle = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  sshApi.listHosts.mockResolvedValue({ revision: 1, hosts: [onlineRemote, offlineRemote] });
  mcpApi.list.mockResolvedValue({ revision: 2, servers: [] });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test('loads MCP servers for a connected SSH host and shows offline notice for disconnected hosts', async () => {
  await act(async () => root.render(<McpServersPanel />));
  await settle();

  expect(mcpApi.list).toHaveBeenCalledTimes(1);
  expect(mcpApi.list).toHaveBeenLastCalledWith();
  expect(container.textContent).toContain('Automated Loops require separate per-Loop approval');

  const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
  await act(async () => trigger.click());
  const devOption = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (btn) => btn.textContent?.includes('Dev VM'),
  )!;
  await act(async () => devOption.click());
  await settle();

  expect(mcpApi.list).toHaveBeenLastCalledWith(onlineRemote.id);

  await act(async () => trigger.click());
  const offlineOption = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
    (btn) => btn.textContent?.includes('Build Box'),
  )!;
  await act(async () => offlineOption.click());
  await settle();

  expect(container.textContent).toContain('Build Box is offline');
  const addBtn = Array.from(container.querySelectorAll('button')).find(
    (btn) => btn.textContent === 'Add server',
  )!;
  expect(addBtn.disabled).toBe(true);
});
