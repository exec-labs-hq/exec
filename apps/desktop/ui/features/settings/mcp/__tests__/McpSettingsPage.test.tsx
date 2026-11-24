import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { McpSettingsPage } from '../components/McpSettingsPage.js';
import type { McpClientConnection } from '../../../../platform/tauri/mcp-clients.js';

vi.mock('../components/McpServersPanel.js', () => ({ McpServersPanel: () => null }));

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), revoke: vi.fn(), config: vi.fn(), workspace: vi.fn() }));
vi.mock('../../../../platform/tauri/mcp-clients.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../platform/tauri/mcp-clients.js')>(),
  listMcpClients: api.list, createMcpClient: api.create, revokeMcpClient: api.revoke, mcpClientConfig: api.config,
}));
vi.mock('../../../../platform/tauri/projects/workspace.js', () => ({ loadWorkspace: api.workspace }));
const connection: McpClientConnection = {
  connectionId: 'connection-1', label: 'Cursor project', projectId: 'repo-1', threadId: 'thread-1',
  workspacePath: '/work/project', toolsets: ['browser'], allowWrite: false, allowExternal: false,
  allowPersonalMemory: false, expiresAt: 1792820000000, revokedAt: null, status: 'active', activeSessions: 2,
};
beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockResolvedValue([]);
  api.create.mockResolvedValue(connection);
  api.revoke.mockResolvedValue(undefined);
  api.config.mockResolvedValue({ config: '{"mcpServers":{"exec":{"args":["--connection","connection-1"]}}}' });
  api.workspace.mockResolvedValue({ version: 1, repositories: [], threads: [{
    id: 'thread-1', repositoryId: 'repo-1', title: 'Project', worktreePath: '/work/project', state: 'active',
    branch: 'main', lastActive: 0, pinned: false, createdAt: 0, updatedAt: 0,
  }] });
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const button = (label: string): HTMLButtonElement => Array.from(host.querySelectorAll('button')).find((item) => item.textContent === label)!;
async function render(): Promise<void> {
  await act(async () => root.render(<McpSettingsPage />));
  await act(async () => button('Exec in other apps').click());
}
async function change(id: string, value: string): Promise<void> {
  await act(async () => {
    const element = host.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)!;
    if (element instanceof HTMLInputElement) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    } else { element.value = value; element.dispatchEvent(new Event('change', { bubbles: true })); }
  });
}

test('requires explicit checkout and tool choice, then submits the exact deny-by-default approval', async () => {
  await render();
  await act(async () => button('Add connection').click());
  expect(button('Approve connection').disabled).toBe(true);
  await change('mcp-label', 'Cursor project');
  await change('mcp-checkout', 'thread-1');
  expect(button('Approve connection').disabled).toBe(true);
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => button('Approve connection').click());
  expect(api.create).toHaveBeenCalledWith({
    label: 'Cursor project', projectId: 'repo-1', threadId: 'thread-1', toolsets: ['browser'],
    allowWrite: false, allowExternal: false, allowPersonalMemory: false, expiresInDays: 30,
  });
});

test('loads public configuration and revokes the selected connection', async () => {
  api.list.mockResolvedValue([connection]);
  await render();
  await act(async () => button('Show config').click());
  const config = host.querySelector<HTMLTextAreaElement>('textarea')!;
  expect(config.value).toContain('connection-1');
  expect(config.value).not.toContain('token');
  await act(async () => button('Disconnect').click());
  expect(api.revoke).toHaveBeenCalledWith('connection-1');
});

test('does not render host error contents and retains a retry action', async () => {
  api.list.mockRejectedValue(new Error('secret-test-credential'));
  await render();
  expect(document.body.textContent).toContain('Connections could not be loaded');
  expect(document.body.textContent).not.toContain('secret-test-credential');
  expect(button('Refresh').disabled).toBe(false);
});

test('expired connections cannot show a usable config or be revoked again', async () => {
  api.list.mockResolvedValue([{ ...connection, status: 'expired' }]);
  await render();
  expect(button('Disconnect').disabled).toBe(true);
  expect(button('Show config')).toBeUndefined();
});

test('retains a confirmed approval when the following list refresh fails', async () => {
  api.list.mockResolvedValueOnce([]).mockRejectedValue(new Error('refresh failed'));
  await render();
  await act(async () => button('Add connection').click());
  await change('mcp-label', 'Cursor project');
  await change('mcp-checkout', 'thread-1');
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => button('Approve connection').click());
  expect(host.querySelector('#mcp-label')).toBeNull();
  expect(button('Add connection')).toBeDefined();
  expect(host.textContent).toContain('Cursor project');
});


test('connections needing renewed approval show guidance without usable configuration', async () => {
  api.list.mockResolvedValue([{ ...connection, status: 'needs_approval' }]);
  await render();
  expect(button('Disconnect').disabled).toBe(false);
  expect(host.textContent).toContain('New approval required');
  expect(host.textContent).toContain('review its folder and permissions');
  expect(button('Show config')).toBeUndefined();
});

test('external effects require changes and are cleared when changes are disabled', async () => {
  await render();
  await act(async () => button('Add connection').click());
  await act(async () => host.querySelector('summary')!.click());
  const write = host.querySelector<HTMLInputElement>('input[aria-label="Allow changes"]')!;
  const external = host.querySelector<HTMLInputElement>('input[aria-label="Allow sending data and paid actions"]')!;
  expect(external.disabled).toBe(true);
  await act(async () => write.click());
  expect(external.disabled).toBe(false);
  await act(async () => external.click());
  expect(external.checked).toBe(true);
  await act(async () => write.click());
  expect(external.checked).toBe(false);
  expect(external.disabled).toBe(true);
});

test('an external-effect grant is never described as read only', async () => {
  api.list.mockResolvedValue([{ ...connection, allowWrite: false, allowExternal: true }]);
  await render();
  expect(host.textContent).not.toContain('View only');
});


test('keeps the approval form out of the default view and Cancel discards unsaved choices', async () => {
  api.list.mockResolvedValue([connection]);
  await render();
  expect(host.querySelector('#mcp-label')).toBeNull();
  expect(host.textContent).toContain('Cursor project');
  await act(async () => button('Add connection').click());
  await change('mcp-label', 'Unsaved app');
  await act(async () => button('Cancel').click());
  expect(api.create).not.toHaveBeenCalled();
  await act(async () => button('Add connection').click());
  expect(host.querySelector<HTMLInputElement>('#mcp-label')!.value).toBe('');
});

test('offers exact folder paths without exposing chat prompts as folder names', async () => {
  await render();
  await act(async () => button('Add connection').click());
  const folders = host.querySelector<HTMLSelectElement>('#mcp-checkout')!;
  expect(folders.options[1]!.textContent).toBe('/work/project (main)');
  expect(folders.value).toBe('');
});

test('only offers personal notes with Memory and clears that permission when Memory is removed', async () => {
  await render();
  await act(async () => button('Add connection').click());
  const personal = (): HTMLInputElement | null => host.querySelector('input[aria-label="Include personal notes"]');
  const memory = host.querySelector<HTMLInputElement>('input[aria-label="Memory"]')!;
  expect(personal()).toBeNull();
  await act(async () => memory.click());
  expect(personal()!.checked).toBe(false);
  await act(async () => host.querySelector('summary')!.click());
  await act(async () => personal()!.click());
  await act(async () => memory.click());
  expect(personal()).toBeNull();
  await act(async () => memory.click());
  expect(personal()!.checked).toBe(false);
  await change('mcp-label', 'Notes app');
  await change('mcp-checkout', 'thread-1');
  await act(async () => button('Approve connection').click());
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ toolsets: ['memory'], allowPersonalMemory: false }));
});

test('keeps setup collapsed and fetches only the explicitly selected coding app configuration', async () => {
  api.list.mockResolvedValue([connection]);
  await render();
  const details = host.querySelector<HTMLDetailsElement>('details')!;
  expect(details.open).toBe(false);
  expect(details.querySelector('summary')!.textContent).toBe('Setup instructions');
  expect(api.config).not.toHaveBeenCalled();
  await act(async () => details.querySelector('summary')!.click());
  expect(details.open).toBe(true);
  await change('mcp-client-connection-1', 'vscode');
  await act(async () => button('Show config').click());
  expect(api.config).toHaveBeenCalledWith('connection-1', 'vscode');
});

test('keeps the filled form available after a failed approval', async () => {
  api.create.mockRejectedValue(new Error('private host failure'));
  await render();
  await act(async () => button('Add connection').click());
  await change('mcp-label', 'Retry app');
  await change('mcp-checkout', 'thread-1');
  await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Browser"]')!.click());
  await act(async () => button('Approve connection').click());
  expect(host.querySelector<HTMLInputElement>('#mcp-label')!.value).toBe('Retry app');
  expect(host.textContent).not.toContain('private host failure');
});

test('keeps inactive connections in a collapsed history while current connections stay visible', async () => {
  api.list.mockResolvedValue([connection, { ...connection, connectionId: 'old', label: 'Old app', status: 'revoked' }]);
  await render();
  const history = Array.from(host.querySelectorAll<HTMLDetailsElement>('details')).find((details) => details.querySelector('summary')!.textContent === 'Inactive connections (1)')!;
  expect(history.open).toBe(false);
  expect(history.textContent).toContain('Old app');
  expect(history.textContent).not.toContain('Cursor project');
  await act(async () => history.querySelector('summary')!.click());
  expect(history.open).toBe(true);
  expect(history.textContent).toContain('Disconnected');
});

test('uses the friendly agent team label while submitting the original toolset identifier', async () => {
  await render();
  await act(async () => button('Add connection').click());
  await change('mcp-label', 'Agent app');
  await change('mcp-checkout', 'thread-1');
  await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Agent teams"]')!.click());
  await act(async () => button('Approve connection').click());
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ toolsets: ['swarm'] }));
});


test('keeps less common choices collapsed and shows the default access duration', async () => {
  await render();
  await act(async () => button('Add connection').click());
  const more = host.querySelector<HTMLDetailsElement>('details')!;
  expect(more.open).toBe(false);
  expect(more.querySelector('summary')!.textContent).toBe('More options');
  expect(more.querySelector('#mcp-expiry')).not.toBeNull();
  expect(host.textContent).toContain('Access lasts 30 days');
  expect(more.querySelector<HTMLInputElement>('input[aria-label="Allow sending data and paid actions"]')!.checked).toBe(false);
});

test('distinguishes approved access from an app actually being connected', async () => {
  api.list.mockResolvedValue([{ ...connection, activeSessions: 0 }]);
  await render();
  expect(host.textContent).toContain('Ready to connect');
  expect(host.textContent).not.toContain('0 active chats');
});

test('keeps chosen extra permissions and expiry in the approval summary when More options is closed', async () => {
  await render();
  await act(async () => button('Add connection').click());
  await change('mcp-label', 'Design app');
  await change('mcp-checkout', 'thread-1');
  await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Memory"]')!.click());
  await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Allow changes"]')!.click());
  const more = host.querySelector<HTMLDetailsElement>('details')!;
  await act(async () => more.querySelector('summary')!.click());
  await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Allow sending data and paid actions"]')!.click());
  await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="Include personal notes"]')!.click());
  await change('mcp-expiry', '7');
  await act(async () => more.querySelector('summary')!.click());
  expect(more.open).toBe(false);
  const footer = button('Approve connection').parentElement!.parentElement!.parentElement!;
  expect(footer.textContent).toContain('Access lasts 7 days');
  expect(footer.textContent).toContain('Sending data and paid actions allowed.');
  expect(footer.textContent).toContain('Personal notes included.');
  await act(async () => button('Approve connection').click());
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ expiresInDays: 7, allowWrite: true, allowExternal: true, allowPersonalMemory: true }));
});


test('uses explicit icons for approval, setup and inactive disclosures and consistent selects', async () => {
  api.list.mockResolvedValue([connection, { ...connection, connectionId: 'old', status: 'revoked' }]);
  await render();
  await act(async () => button('Add connection').click());
  const summaries = Array.from(host.querySelectorAll('summary'));
  expect(summaries.map((summary) => summary.textContent)).toEqual(['More options', 'Setup instructions', 'Inactive connections (1)']);
  for (const summary of summaries) {
    expect(summary.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
    expect(summary.classList.contains('list-none')).toBe(true);
  }
  for (const id of ['mcp-checkout', 'mcp-expiry', 'mcp-client-connection-1']) {
    const select = host.querySelector<HTMLSelectElement>(`#${id}`)!;
    expect(select.classList.contains('appearance-none')).toBe(true);
    expect(select.parentElement!.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
  }
});
