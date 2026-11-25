import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { openRecoverySettings } from './recovery-helpers.js';
import { toasts } from '../fixtures/toasts.js';

// Production renderer and finite IPC against the validating host. Native tests own
// credential storage, vendor-specific config formats and real MCP session authority.
async function openConnections(page: Page) {
  await page.goto('/console.html');
  const settings = await openRecoverySettings(page, 'MCP connections');
  await settings.getByRole('radio', { name: 'Exec in other apps', exact: true }).click();
  await expect(settings.getByText('No connections yet', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Add connection', exact: true }).click();
  return settings;
}

test('approves an exact folder, copies each client configuration, persists and disconnects', async ({ page, tauriHost }) => {
  // Exercise the real clipboard call without reading or overwriting the person's clipboard.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { (window as Window & { copiedMcpConfig?: string }).copiedMcpConfig = text; },
    } });
  });
  const settings = await openConnections(page);
  const thread = tauriHost.state.workspace.threads.find((item) => item.state === 'active')!;
  const folder = settings.getByRole('combobox', { name: 'Project folder', exact: true });
  for (const archived of tauriHost.state.workspace.threads.filter((item) => item.state !== 'active')) {
    await expect(folder.locator(`option[value="${archived.id}"]`)).toHaveCount(0);
  }
  await expect(settings.getByRole('button', { name: 'Approve connection', exact: true })).toBeDisabled();
  await settings.getByRole('textbox', { name: 'Connection name', exact: true }).fill('Cursor - website');
  await folder.selectOption(thread.id);
  await expect(settings.getByRole('checkbox', { name: 'Allow changes', exact: true })).not.toBeChecked();
  await expect(settings.getByRole('checkbox', { name: 'Browser', exact: true })).not.toBeChecked();
  await settings.getByRole('checkbox', { name: 'Browser', exact: true }).check();
  await settings.getByRole('button', { name: 'Approve connection', exact: true }).click();
  await expect(settings.getByText('Ready to connect', { exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('mcp_client_create')[0]?.args).toEqual({
    label: 'Cursor - website', project_id: thread.repositoryId, thread_id: thread.id, toolsets: ['browser'],
    allow_write: false, allow_external: false, allow_personal_memory: false, expires_in_days: 30,
  });
  await expect(settings.getByText('View only', { exact: true })).toBeVisible();
  await expect(settings.getByRole('textbox', { name: 'Connection name', exact: true })).toHaveCount(0);
  await settings.getByText('Setup instructions', { exact: true }).click();
  const copy = settings.getByRole('button', { name: 'Copy configuration', exact: true });
  await expect(copy).toBeDisabled();
  const clients = ['generic', 'cursor', 'vscode', 'claude_code', 'zed', 'windsurf', 'antigravity'];
  for (const client of clients) {
    await settings.getByRole('combobox', { name: 'Coding app', exact: true }).selectOption(client);
    await expect(copy).toBeDisabled();
    await settings.getByRole('button', { name: 'Show config', exact: true }).click();
    const configuration = settings.getByRole('textbox', { name: 'Configuration', exact: true });
    await expect(configuration).toHaveValue(/--read-only/);
    const displayed = await configuration.inputValue();
    expect(displayed).toContain(thread.worktreePath);
    expect(tauriHost.getInvocations('mcp_client_config').at(-1)?.args).toEqual({ connection_id: 'mcp-client-1', client });
    await copy.click();
    await expect(settings.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as Window & { copiedMcpConfig?: string }).copiedMcpConfig)).toBe(displayed);
  }
  // The host persists public connection state across actual page reloads.
  await page.reload();
  await openRecoverySettings(page, 'MCP connections');
  await settings.getByRole('radio', { name: 'Exec in other apps', exact: true }).click();
  await expect(settings.getByText('Cursor - website', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(settings.getByText('Inactive connections (1)', { exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('mcp_client_revoke')[0]?.args).toEqual({ connection_id: 'mcp-client-1' });
  await settings.getByText('Inactive connections (1)', { exact: true }).click();
  await expect(settings.getByText('Disconnected', { exact: true })).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Disconnect', exact: true })).toBeDisabled();
  await expect(settings.getByText('Setup instructions', { exact: true })).toHaveCount(0);
  await expect(tauriHost.invoke('console', 'mcp_client_config', { connection_id: 'mcp-client-1', client: 'generic' })).rejects.toThrow();
});

test('clears dependent permissions before approving the explicitly selected tool access', async ({ page, tauriHost }) => {
  const settings = await openConnections(page);
  const thread = tauriHost.state.workspace.threads.find((item) => item.state === 'active')!;
  await settings.getByRole('textbox', { name: 'Connection name', exact: true }).fill('Design tools');
  await settings.getByRole('combobox', { name: 'Project folder', exact: true }).selectOption(thread.id);
  for (const name of ['Browser', 'Computer', 'Canvas', 'Interactive pages', 'Memory', 'Agent teams']) {
    await settings.getByRole('checkbox', { name, exact: true }).check();
  }
  await settings.getByText('More options', { exact: true }).click();
  const external = settings.getByRole('checkbox', { name: 'Allow sending data and paid actions', exact: true });
  await expect(external).toBeDisabled();
  await settings.getByRole('checkbox', { name: 'Allow changes', exact: true }).check();
  await external.check();
  await settings.getByRole('checkbox', { name: 'Allow changes', exact: true }).uncheck();
  await expect(external).not.toBeChecked();
  await expect(external).toBeDisabled();
  await settings.getByRole('checkbox', { name: 'Include personal notes', exact: true }).check();
  await settings.getByRole('checkbox', { name: 'Memory', exact: true }).uncheck();
  await expect(settings.getByRole('checkbox', { name: 'Include personal notes', exact: true })).toHaveCount(0);
  await settings.getByRole('checkbox', { name: 'Memory', exact: true }).check();
  await expect(settings.getByRole('checkbox', { name: 'Include personal notes', exact: true })).not.toBeChecked();
  await settings.getByRole('combobox', { name: 'Access expires after', exact: true }).selectOption('7');
  await settings.getByRole('button', { name: 'Approve connection', exact: true }).click();
  await expect(settings.getByText('Ready to connect', { exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('mcp_client_create')[0]?.args).toMatchObject({
    toolsets: ['browser', 'computer', 'canvas', 'artifacts', 'swarm', 'memory'],
    allow_write: false, allow_external: false, allow_personal_memory: false, expires_in_days: 7,
  });
  await settings.getByRole('button', { name: 'Add connection', exact: true }).click();
  await settings.getByRole('textbox', { name: 'Connection name', exact: true }).fill('Approved changes');
  await settings.getByRole('combobox', { name: 'Project folder', exact: true }).selectOption(thread.id);
  await settings.getByRole('checkbox', { name: 'Memory', exact: true }).check();
  await settings.getByRole('checkbox', { name: 'Allow changes', exact: true }).check();
  await settings.getByText('More options', { exact: true }).click();
  await settings.getByRole('checkbox', { name: 'Allow sending data and paid actions', exact: true }).check();
  await settings.getByRole('checkbox', { name: 'Include personal notes', exact: true }).check();
  await settings.getByRole('combobox', { name: 'Access expires after', exact: true }).selectOption('1');
  await settings.getByRole('button', { name: 'Approve connection', exact: true }).click();
  const card = settings.locator('section').filter({ has: page.getByRole('heading', { name: 'Approved changes', exact: true }) });
  await expect(card.getByText('Changes allowed', { exact: true })).toBeVisible();
  await expect(card.getByText('Sending data and paid actions allowed · Personal notes included', { exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('mcp_client_create')[1]?.args).toEqual({
    label: 'Approved changes', project_id: thread.repositoryId, thread_id: thread.id, toolsets: ['memory'],
    allow_write: true, allow_external: true, allow_personal_memory: true, expires_in_days: 1,
  });
  await card.getByText('Setup instructions', { exact: true }).click();
  await card.getByRole('button', { name: 'Show config', exact: true }).click();
  await expect(card.getByRole('textbox', { name: 'Configuration', exact: true })).toHaveValue(/mcp-client-2/);
  expect(await card.getByRole('textbox', { name: 'Configuration', exact: true }).inputValue()).not.toContain('--read-only');
});

test('retains approval and configuration on failures and allows deliberate retry', async ({ page, tauriHost }) => {
  const settings = await openConnections(page);
  const thread = tauriHost.state.workspace.threads.find((item) => item.state === 'active')!;
  await settings.getByRole('textbox', { name: 'Connection name', exact: true }).fill('Retry connection');
  await settings.getByRole('combobox', { name: 'Project folder', exact: true }).selectOption(thread.id);
  await settings.getByRole('checkbox', { name: 'Canvas', exact: true }).check();
  tauriHost.failNext('mcp_client_create', new Error('private device diagnostic'));
  await settings.getByRole('button', { name: 'Approve connection', exact: true }).click();
  await expect(toasts(page).getByText(/The connection could not be updated/)).toBeVisible();
  await expect(settings.getByText('private device diagnostic')).toHaveCount(0);
  await expect(settings.getByRole('textbox', { name: 'Connection name', exact: true })).toHaveValue('Retry connection');
  // The toast floats over the page's action row until it hides, like it would for a person waiting.
  await page.mouse.move(0, 0);
  await expect(toasts(page).getByRole('alert')).toHaveCount(0);
  await settings.getByRole('button', { name: 'Approve connection', exact: true }).click();
  await expect(settings.getByText('Ready to connect', { exact: true })).toBeVisible();
  await settings.getByText('Setup instructions', { exact: true }).click();
  tauriHost.failNext('mcp_client_config', new Error('private setup diagnostic'));
  await settings.getByRole('button', { name: 'Show config', exact: true }).click();
  await expect(toasts(page).getByText('Setup instructions could not be loaded. Try again.', { exact: true })).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Copy configuration', exact: true })).toBeDisabled();
  await settings.getByRole('button', { name: 'Show config', exact: true }).click();
  await expect(settings.getByRole('textbox', { name: 'Configuration', exact: true })).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async () => { throw new Error('private clipboard diagnostic'); },
    } });
  });
  await settings.getByRole('button', { name: 'Copy configuration', exact: true }).click();
  await expect(toasts(page).getByText('Could not copy. Select the configuration and copy it manually.', { exact: true })).toBeVisible();
  await expect(settings.getByRole('textbox', { name: 'Configuration', exact: true })).toHaveValue(/mcp-client-1/);
  await expect(settings.getByText('private clipboard diagnostic')).toHaveCount(0);
});
