import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { UserMcpServer } from '../../../../platform/tauri/user-mcp-servers.js';
import { NavigationGuardContext, type LeaveGuard } from '../../../../components/navigation-guard/public.js';
import { McpSettingsPage } from '../components/McpSettingsPage.js';

const api = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), remove: vi.fn(), reset: vi.fn() }));
vi.mock('../../../../platform/tauri/user-mcp-servers.js', async (original) => ({
  ...await original<typeof import('../../../../platform/tauri/user-mcp-servers.js')>(),
  listUserMcpServers: api.list, saveUserMcpServer: api.save, removeUserMcpServer: api.remove,
  resetUserMcpServers: api.reset,
}));
vi.mock('../components/McpConnectionsPanel.js', () => ({ McpConnectionsPanel: () => <p>Exec sharing settings</p> }));

const server: UserMcpServer = {
  id: 'server-1', name: 'github', harnessId: 'claude_code', enabled: true, type: 'http',
  url: 'https://example.com/mcp', envKeys: [], headerKeys: ['Authorization'],
};
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockResolvedValue({ revision: 0, servers: [] });
  api.save.mockResolvedValue({ revision: 1, servers: [server] });
  api.remove.mockResolvedValue({ revision: 2, servers: [] });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const button = (label: string): HTMLButtonElement => Array.from(document.body.querySelectorAll('button')).find((entry) => entry.textContent === label)!;
async function render(): Promise<void> { await act(async () => root.render(<McpSettingsPage />)); }
async function change(id: string, value: string): Promise<void> {
  await act(async () => {
    const field = host.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`#${id}`)!;
    if (field instanceof HTMLSelectElement) { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })); }
    else {
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}
async function addHttp(): Promise<void> {
  await act(async () => button('Add server').click());
  await change('user-mcp-name', 'github');
  await change('user-mcp-url', 'https://example.com/mcp');
}

test('starts on Tools for Exec and keeps the two connection directions separate', async () => {
  await render();
  expect(host.querySelector('#settings-section-heading')!.textContent).toContain('MCP connections');
  expect(host.querySelector('[role="radio"][aria-checked="true"]')!.textContent).toBe('Tools for Exec');
  expect(host.textContent).toContain('No tool servers yet');
  expect(host.querySelector('#user-mcp-name')).toBeNull();
  await act(async () => button('Exec in other apps').click());
  expect(host.textContent).toContain('Exec sharing settings');
  expect(button('Add server')).toBeUndefined();
});

test('adds an HTTP server with explicit agent and write-only request headers', async () => {
  await render(); await addHttp();
  await change('user-mcp-agent', 'codex');
  await act(async () => host.querySelector('summary')!.click());
  await change('user-mcp-credentials', '{"Authorization":"Bearer private-test-header"}');
  await act(async () => button('Save server').click());
  expect(api.save).toHaveBeenCalledWith(0, {
    name: 'github', harnessId: 'codex', type: 'http', enabled: true,
    url: 'https://example.com/mcp', headers: { Authorization: 'Bearer private-test-header' },
  });
  expect(host.querySelector('#user-mcp-name')).toBeNull();
  expect(host.textContent).not.toContain('private-test-header');
});

test('passes a local program and its argument array separately', async () => {
  await render(); await addHttp();
  await change('user-mcp-type', 'stdio');
  await change('user-mcp-command', 'npx');
  await change('user-mcp-args', '["-y","server-package","a;literal"]');
  await act(async () => button('Save server').click());
  expect(api.save).toHaveBeenCalledWith(0, {
    name: 'github', harnessId: 'claude_code', type: 'stdio', enabled: true,
    command: 'npx', args: ['-y', 'server-package', 'a;literal'],
  });
});

test('rejects malformed credential JSON locally without echoing its contents', async () => {
  await render(); await addHttp();
  await change('user-mcp-credentials', '{"private-test-value":');
  await act(async () => button('Save server').click());
  expect(api.save).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Credentials must be a JSON object');
  expect(document.body.querySelector('[data-exec-toast]')!.textContent).not.toContain('private-test-value');
  expect(host.querySelector<HTMLTextAreaElement>('#user-mcp-credentials')!.value).toContain('private-test-value');
});

test('edits metadata while preserving saved credentials by omission', async () => {
  api.list.mockResolvedValue({ revision: 7, servers: [server] });
  await render();
  await act(async () => button('Edit').click());
  expect(host.querySelector<HTMLTextAreaElement>('#user-mcp-credentials')!.value).toBe('');
  await change('user-mcp-name', 'github-work');
  await act(async () => button('Save server').click());
  expect(api.save).toHaveBeenCalledWith(7, {
    id: 'server-1', name: 'github-work', harnessId: 'claude_code', enabled: true,
    type: 'http', url: 'https://example.com/mcp',
  });
});

test('explicit empty credentials clear saved headers, while turning off preserves them', async () => {
  api.list.mockResolvedValue({ revision: 7, servers: [server] });
  await render();
  await act(async () => button('Turn off').click());
  expect(api.save).toHaveBeenCalledWith(7, expect.objectContaining({ enabled: false }));
  expect(api.save.mock.calls[0]![1]).not.toHaveProperty('headers');
  await act(async () => button('Edit').click());
  await change('user-mcp-credentials', '{}');
  await act(async () => button('Save server').click());
  expect(api.save).toHaveBeenLastCalledWith(1, expect.objectContaining({ headers: {} }));
});

test('requires a separate removal decision before deleting saved credentials', async () => {
  api.list.mockResolvedValue({ revision: 4, servers: [server] });
  await render();
  await act(async () => button('Remove').click());
  expect(api.remove).not.toHaveBeenCalled();
  expect(host.textContent).toContain('This also removes its saved credentials');
  await act(async () => button('Remove server').click());
  expect(api.remove).toHaveBeenCalledWith(4, 'server-1');
});

test('retains an unsuccessful draft and asks for refresh on revision conflicts', async () => {
  api.save.mockRejectedValue({ code: 'user_mcp_conflict', retryable: false, message: 'private-native-error' });
  await render(); await addHttp();
  await act(async () => button('Save server').click());
  expect(host.querySelector<HTMLInputElement>('#user-mcp-name')!.value).toBe('github');
  expect(document.body.textContent).toContain('Refresh before saving again');
  expect(document.body.textContent).not.toContain('private-native-error');
  await act(async () => button('Refresh').click());
  expect(host.querySelector('#user-mcp-name')).toBeNull();
  expect(api.save).toHaveBeenCalledTimes(1);
});

test('a failed list never enables writes using an invented revision', async () => {
  api.list.mockRejectedValue(new Error('private-native-error'));
  await render();
  expect(button('Add server').disabled).toBe(true);
  expect(document.body.textContent).not.toContain('private-native-error');
});

test('changing the destination explains that credentials must be entered again', async () => {
  api.list.mockResolvedValue({ revision: 7, servers: [server] });
  await render();
  await act(async () => button('Edit').click());
  await change('user-mcp-url', 'https://other.example/mcp');
  await act(async () => host.querySelector('summary')!.click());
  expect(host.textContent).toContain('Enter credentials again');
  expect(host.textContent).not.toContain('Leave blank to keep saved values');
});


test('uses the settings select treatment and explicit disclosure icons in the server form', async () => {
  await render(); await addHttp();
  for (const id of ['user-mcp-agent', 'user-mcp-type']) {
    const select = host.querySelector<HTMLSelectElement>(`#${id}`)!;
    expect(select.classList.contains('appearance-none')).toBe(true);
    expect(select.parentElement!.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
  }
  const summary = host.querySelector('summary')!;
  expect(summary.querySelector('[aria-hidden="true"] svg')).not.toBeNull();
  expect(summary.classList.contains('list-none')).toBe(true);
  await act(async () => summary.click());
  expect(summary.parentElement!.getAttribute('open')).not.toBeNull();
});

test('groups managed and terminal choices and saves the exact terminal target', async () => {
  await render(); await addHttp();
  const select = host.querySelector<HTMLSelectElement>('#user-mcp-agent')!;
  expect(Array.from(select.querySelectorAll('optgroup')).map((group) => group.label)).toEqual(['Managed agents', 'Terminal agents']);
  expect(select.querySelector('optgroup[label="Terminal agents"] option')!.getAttribute('value')).toBe('terminal:curated:copilot');
  expect(host.textContent).toContain('Other terminal apps keep their own MCP settings.');
  await change('user-mcp-agent', 'terminal:curated:copilot');
  await act(async () => button('Save server').click());
  expect(api.save).toHaveBeenCalledWith(0, expect.objectContaining({ harnessId: 'terminal:curated:copilot', type: 'http' }));
});

test('selecting a command-only managed agent preserves the draft and clears incompatible credentials', async () => {
  await render(); await addHttp();
  await change('user-mcp-credentials', '{"Authorization":"Bearer only-for-original-target"}');
  for (const harnessId of ['copilot', 'kimi_code', 'grok_build']) {
    await change('user-mcp-agent', harnessId);
    const type = host.querySelector<HTMLSelectElement>('#user-mcp-type')!;
    expect(type.value).toBe('stdio');
    expect(type.querySelector<HTMLOptionElement>('option[value="http"]')!.disabled).toBe(true);
    expect(host.querySelector<HTMLTextAreaElement>('#user-mcp-credentials')!.value).toBe('');
    await change('user-mcp-type', 'http');
    expect(type.value).toBe('stdio');
  }
  await change('user-mcp-command', 'npx');
  await change('user-mcp-args', '["-y","server-package"]');
  await change('user-mcp-agent', 'terminal:curated:copilot');
  await change('user-mcp-type', 'http');
  expect(host.querySelector<HTMLInputElement>('#user-mcp-url')!.value).toBe('https://example.com/mcp');
  await change('user-mcp-type', 'stdio');
  expect(host.querySelector<HTMLInputElement>('#user-mcp-command')!.value).toBe('npx');
  await act(async () => button('Save server').click());
  expect(api.save).toHaveBeenCalledWith(0, expect.objectContaining({ harnessId: 'terminal:curated:copilot', type: 'stdio', command: 'npx', args: ['-y', 'server-package'] }));
  expect(api.save.mock.calls[0]![1]).not.toHaveProperty('headers');
  expect(api.save.mock.calls[0]![1]).not.toHaveProperty('env');
});

test('identifies terminal and managed cards and warns before moving saved credentials to another target', async () => {
  api.list.mockResolvedValue({ revision: 7, servers: [
    { ...server, harnessId: 'copilot', type: 'stdio', command: 'npx', args: [] },
    { ...server, id: 'terminal-server', name: 'terminal-github', harnessId: 'terminal:curated:copilot' },
  ] });
  await render();
  expect(host.textContent).toContain('Copilot - Managed agent');
  expect(host.textContent).toContain('Copilot - Terminal agent');
  await act(async () => button('Edit').click());
  await change('user-mcp-agent', 'terminal:curated:copilot');
  expect(host.textContent).toContain('Enter credentials again');
  expect(host.textContent).not.toContain('Leave blank to keep saved values');
});

test('offers a confirmed reset only for damaged settings, and recovers the list afterwards', async () => {
  api.list.mockRejectedValue({ code: 'mcp_settings_corrupt', retryable: false, message: 'private-native-error' });
  api.reset.mockResolvedValue({ revision: 1, servers: [] });
  await render();
  expect(document.body.textContent).toContain('damaged and cannot be read');
  expect(document.body.textContent).not.toContain('private-native-error');
  expect(button('Add server').disabled).toBe(true);
  await act(async () => button('Reset saved tools').click());
  expect(api.reset).not.toHaveBeenCalled();
  await act(async () => button('Keep settings').click());
  expect(button('Reset saved tools')).toBeDefined();
  await act(async () => button('Reset saved tools').click());
  await act(async () => button('Confirm reset').click());
  expect(api.reset).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain('Reset saved tools');
  expect(button('Add server').disabled).toBe(false);
});

test('does not offer a reset when settings are merely unavailable', async () => {
  api.list.mockRejectedValue({ code: 'mcp_settings_unavailable', retryable: true, message: 'private-native-error' });
  await render();
  expect(document.body.textContent).toContain('could not be opened securely');
  expect(document.body.textContent).not.toContain('Reset saved tools');
});

test('dismissing form validation or panel errors clears the toast and allows re-triggering', async () => {
  await render();
  await addHttp();
  await change('user-mcp-credentials', '{"bad":');
  await act(async () => button('Save server').click());
  expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain('Credentials must be a JSON object');
  await act(async () => document.body.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]')!.click());
  expect(document.body.querySelector('[data-exec-toast]')).toBeNull();
  await act(async () => button('Save server').click());
  expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain('Credentials must be a JSON object');
});

test('registers leave guard returning unsaved only when McpServerForm has unsaved changes', async () => {
  let activeGuard: LeaveGuard | null = null;
  await act(async () => root.render(
    <NavigationGuardContext.Provider value={{
      registerLeaveGuard: (guard) => { activeGuard = guard; },
      confirmLeave: async () => true,
    }}>
      <McpSettingsPage />
    </NavigationGuardContext.Provider>,
  ));
  expect(activeGuard).toBeNull();
  await act(async () => button('Add server').click());
  expect(activeGuard).not.toBeNull();
  expect(await activeGuard!()).toBe('allow');
  await change('user-mcp-name', 'github');
  expect(await activeGuard!()).toBe('unsaved');
  await act(async () => button('Cancel').click());
  expect(activeGuard).toBeNull();
});
