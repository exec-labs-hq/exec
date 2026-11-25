import { expect, test } from '../fixtures/test.js';
import type { UserMcpServersSnapshot } from '../../ui/platform/tauri/user-mcp-servers.js';
import { openRecoverySettings } from './recovery-helpers.js';
import { toasts } from '../fixtures/toasts.js';

// Exercises the production renderer and IPC adapter against the contract-validating host.
// Credential storage and launching a native agent belong to the native integration tests.
test.describe('MCP connections: Tools for Exec', () => {
  test('adds, reopens, edits, disables and removes an HTTP managed server', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'MCP connections');
    await expect(settings.getByRole('radio', { name: 'Tools for Exec', exact: true })).toBeChecked();
    await expect(settings.getByRole('button', { name: 'Add server', exact: true })).toBeEnabled();
    await settings.getByRole('button', { name: 'Add server', exact: true }).click();
    await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('github');
    await settings.getByRole('combobox', { name: 'Use with', exact: true }).selectOption('codex');
    await settings.getByRole('textbox', { name: 'Server address', exact: true }).fill('https://example.com/mcp');
    await settings.getByText('Credentials and more options', { exact: true }).click();
    await settings.getByRole('textbox', { name: 'Request headers', exact: true }).fill('{"Authorization":"Bearer renderer-test-secret"}');
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
    expect(tauriHost.getInvocations('user_mcp_server_upsert')[0]?.args).toEqual({
      expected_revision: 0, name: 'github', harness_id: 'codex', enabled: true, type: 'http',
      url: 'https://example.com/mcp', headers: { Authorization: 'Bearer renderer-test-secret' },
    });
    await expect(settings.getByText('Enabled - Codex - Managed agent', { exact: true })).toBeVisible();
    await expect(settings).not.toContainText('renderer-test-secret');

    await page.getByRole('button', { name: 'Back to app', exact: true }).click();
    await openRecoverySettings(page, 'MCP connections');
    await settings.getByRole('button', { name: 'Edit', exact: true }).click();
    await settings.getByText('Credentials and more options', { exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Request headers', exact: true })).toHaveValue('');
    await expect(settings.getByText(/Saved keys: Authorization\./)).toBeVisible();
    await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('github-work');
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByText('github-work', { exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('user_mcp_server_upsert')[1]?.args).toEqual({
      expected_revision: 1, id: 'user-mcp-server-1', name: 'github-work', harness_id: 'codex',
      enabled: true, type: 'http', url: 'https://example.com/mcp',
    });

    await settings.getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect(settings.getByText('Off - Codex - Managed agent', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Turn on', exact: true }).click();
    await expect(settings.getByText('Enabled - Codex - Managed agent', { exact: true })).toBeVisible();
    for (const [index, enabled] of [[2, false], [3, true]] as const) {
      expect(tauriHost.getInvocations('user_mcp_server_upsert')[index]?.args).toEqual({
        expected_revision: index, id: 'user-mcp-server-1', name: 'github-work', harness_id: 'codex',
        enabled, type: 'http', url: 'https://example.com/mcp',
      });
    }
    const saved = await tauriHost.invoke('console', 'user_mcp_server_list') as UserMcpServersSnapshot;
    expect(saved.servers[0]?.headerKeys).toEqual(['Authorization']);
    expect(JSON.stringify(saved)).not.toContain('renderer-test-secret');
    await settings.getByRole('button', { name: 'Remove', exact: true }).click();
    await settings.getByRole('button', { name: 'Keep server', exact: true }).click();
    expect(tauriHost.getInvocations('user_mcp_server_remove')).toHaveLength(0);
    await expect(settings.getByText('github-work', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Remove', exact: true }).click();
    await settings.getByRole('button', { name: 'Remove server', exact: true }).click();
    await expect(settings.getByText('No tool servers yet', { exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('user_mcp_server_remove')[0]?.args).toEqual({
      expected_revision: 4, id: 'user-mcp-server-1',
    });
    expect(await tauriHost.invoke('console', 'user_mcp_server_list')).toEqual({ revision: 5, servers: [] });
  });

  test('saves a Terminal Copilot command with literal arguments and write-only environment values', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'MCP connections');
    await settings.getByRole('button', { name: 'Add server', exact: true }).click();
    await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('terminal-tools');
    await settings.getByRole('combobox', { name: 'Use with', exact: true }).selectOption('terminal:curated:copilot');
    await settings.getByRole('combobox', { name: 'Connect using', exact: true }).selectOption('stdio');
    await settings.getByRole('textbox', { name: 'Command', exact: true }).fill('npx');
    await settings.getByRole('textbox', { name: 'Arguments', exact: true }).fill('["-y","server-package","a;literal","with spaces"]');
    await settings.getByText('Credentials and more options', { exact: true }).click();
    await settings.getByRole('textbox', { name: 'Environment variables', exact: true }).fill('{"API_KEY":"terminal-test-secret","REGION":"test"}');
    await expect(settings.getByText('Available in new terminals', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByText('Enabled - Copilot - Terminal agent', { exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('user_mcp_server_upsert')[0]?.args).toEqual({
      expected_revision: 0, name: 'terminal-tools', harness_id: 'terminal:curated:copilot', enabled: true,
      type: 'stdio', command: 'npx', args: ['-y', 'server-package', 'a;literal', 'with spaces'],
      env: { API_KEY: 'terminal-test-secret', REGION: 'test' },
    });
    await page.getByRole('button', { name: 'Back to app', exact: true }).click();
    await openRecoverySettings(page, 'MCP connections');
    await settings.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(settings.getByRole('combobox', { name: 'Use with', exact: true })).toHaveValue('terminal:curated:copilot');
    await expect(settings.getByRole('textbox', { name: 'Arguments', exact: true })).toHaveValue('["-y","server-package","a;literal","with spaces"]');
    await settings.getByText('Credentials and more options', { exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Environment variables', exact: true })).toHaveValue('');
    await expect(settings.getByText(/Saved keys: API_KEY, REGION\./)).toBeVisible();
    await expect(settings).not.toContainText('terminal-test-secret');
    const snapshot = await tauriHost.invoke('console', 'user_mcp_server_list') as UserMcpServersSnapshot;
    expect(snapshot.servers[0]?.envKeys).toEqual(['API_KEY', 'REGION']);
    expect(JSON.stringify(snapshot)).not.toContain('terminal-test-secret');
  });

  test('retains a draft after an actual revision conflict and recovers by refreshing', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'MCP connections');
    await settings.getByRole('button', { name: 'Add server', exact: true }).click();
    await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('my-draft');
    await settings.getByRole('textbox', { name: 'Server address', exact: true }).fill('https://draft.example/mcp');
    // A second client changes the same host registry after the renderer loaded revision zero.
    await tauriHost.invoke('console', 'user_mcp_server_upsert', {
      expected_revision: 0, name: 'other-window', harness_id: 'codex', enabled: true, type: 'http',
      url: 'https://other.example/mcp',
    });
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(toasts(page).getByText('These servers changed in another window. Refresh before saving again.', { exact: true })).toBeVisible();
    await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('my-draft');
    await expect(settings.getByRole('textbox', { name: 'Server address', exact: true })).toHaveValue('https://draft.example/mcp');
    expect(tauriHost.getInvocations('user_mcp_server_upsert')[1]?.args).toEqual({
      expected_revision: 0, name: 'my-draft', harness_id: 'claude_code', enabled: true, type: 'http',
      url: 'https://draft.example/mcp',
    });
    await settings.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
    await expect(settings.getByText('other-window', { exact: true })).toBeVisible();
    await expect(settings.getByText('These servers changed in another window. Refresh before saving again.', { exact: true })).toHaveCount(0);
    await settings.getByRole('button', { name: 'Edit', exact: true }).click();
    await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('refreshed-server');
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByText('refreshed-server', { exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('user_mcp_server_upsert')[2]?.args.expected_revision).toBe(1);
    const snapshot = await tauriHost.invoke('console', 'user_mcp_server_list') as UserMcpServersSnapshot;
    expect(snapshot.revision).toBe(2);
    expect(snapshot.servers.map((server) => server.name)).toEqual(['refreshed-server']);
  });

  test('clears saved headers explicitly and never reuses them at a changed destination', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'MCP connections');
    await settings.getByRole('button', { name: 'Add server', exact: true }).click();
    await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('private-tools');
    await settings.getByRole('textbox', { name: 'Server address', exact: true }).fill('https://first.example/mcp');
    await settings.getByText('Credentials and more options', { exact: true }).click();
    await settings.getByRole('textbox', { name: 'Request headers', exact: true }).fill('{"Authorization":"Bearer original-test-secret"}');
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByText('private-tools', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Edit', exact: true }).click();
    await settings.getByText('Credentials and more options', { exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Request headers', exact: true })).toHaveValue('');
    await settings.getByRole('textbox', { name: 'Request headers', exact: true }).fill('{}');
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
    expect(tauriHost.getInvocations('user_mcp_server_upsert')[1]?.args).toEqual({
      expected_revision: 1, id: 'user-mcp-server-1', name: 'private-tools', harness_id: 'claude_code',
      enabled: true, type: 'http', url: 'https://first.example/mcp', headers: {},
    });
    const cleared = await tauriHost.invoke('console', 'user_mcp_server_list') as UserMcpServersSnapshot;
    expect(cleared.servers[0]?.headerKeys).toEqual([]);
    await settings.getByRole('button', { name: 'Edit', exact: true }).click();
    await settings.getByText('Credentials and more options', { exact: true }).click();
    await settings.getByRole('textbox', { name: 'Request headers', exact: true }).fill('{"Authorization":"Bearer replacement-test-secret"}');
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
    const restored = await tauriHost.invoke('console', 'user_mcp_server_list') as UserMcpServersSnapshot;
    expect(restored.servers[0]?.headerKeys).toEqual(['Authorization']);
    await settings.getByRole('button', { name: 'Edit', exact: true }).click();
    await settings.getByText('Credentials and more options', { exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Request headers', exact: true })).toHaveValue('');
    await settings.getByRole('textbox', { name: 'Server address', exact: true }).fill('https://second.example/mcp');
    await expect(settings.getByText('Enter credentials again for the changed agent or server. Previously saved values will be removed.', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
    expect(tauriHost.getInvocations('user_mcp_server_upsert')[3]?.args).toEqual({
      expected_revision: 3, id: 'user-mcp-server-1', name: 'private-tools', harness_id: 'claude_code',
      enabled: true, type: 'http', url: 'https://second.example/mcp',
    });
    const moved = await tauriHost.invoke('console', 'user_mcp_server_list') as UserMcpServersSnapshot;
    expect(moved.servers[0]?.headerKeys).toEqual([]);
    await settings.getByRole('button', { name: 'Edit', exact: true }).click();
    await settings.getByText('Credentials and more options', { exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Request headers', exact: true })).toHaveValue('');
    await expect(settings.getByText(/Saved keys: none\./)).toBeVisible();
    await expect(settings).not.toContainText('original-test-secret');
    await expect(settings).not.toContainText('replacement-test-secret');
  });

  test('retains failed saves, enforces command-only managed agents and rejects terminal URL queries', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'MCP connections');
    await settings.getByRole('button', { name: 'Add server', exact: true }).click();
    await settings.getByRole('textbox', { name: 'Name', exact: true }).fill('copilot-tools');
    await settings.getByRole('combobox', { name: 'Use with', exact: true }).selectOption('copilot');
    const connection = settings.getByRole('combobox', { name: 'Connect using', exact: true });
    await expect(connection).toHaveValue('stdio');
    await expect(connection.locator('option[value="http"]')).toBeDisabled();
    await expect(settings.getByRole('textbox', { name: 'Server address', exact: true })).toHaveCount(0);
    await settings.getByRole('textbox', { name: 'Command', exact: true }).fill('test-mcp-server');
    tauriHost.failNext('user_mcp_server_upsert', { code: 'invalid_mcp_settings', message: 'private-save-diagnostic', retryable: false });
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(toasts(page).getByText('Check the server name, address, arguments and credential format.', { exact: true })).toBeVisible();
    await expect(settings).not.toContainText('private-save-diagnostic');
    await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('copilot-tools');
    await expect(settings.getByRole('textbox', { name: 'Command', exact: true })).toHaveValue('test-mcp-server');
    expect(await tauriHost.invoke('console', 'user_mcp_server_list')).toEqual({ revision: 0, servers: [] });
    await toasts(page).getByRole('button', { name: /Dismiss/ }).click();
    await expect(toasts(page).getByRole('alert')).toHaveCount(0);
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByText('Enabled - Copilot - Managed agent', { exact: true })).toBeVisible();
    // The first failure's toast leaves once the retry succeeds; wait so the next one is the only match.
    await expect(toasts(page).getByRole('alert')).toHaveCount(0);
    expect(tauriHost.getInvocations('user_mcp_server_upsert')[1]?.args).toEqual({
      expected_revision: 0, name: 'copilot-tools', harness_id: 'copilot', enabled: true,
      type: 'stdio', command: 'test-mcp-server', args: [],
    });
    const before = await tauriHost.invoke('console', 'user_mcp_server_list');
    await settings.getByRole('button', { name: 'Edit', exact: true }).click();
    await settings.getByRole('combobox', { name: 'Use with', exact: true }).selectOption('terminal:curated:copilot');
    await expect(connection.locator('option[value="http"]')).toBeEnabled();
    await connection.selectOption('http');
    await settings.getByRole('textbox', { name: 'Server address', exact: true }).fill('https://terminal.example/mcp?token=query-test-value');
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(toasts(page).getByText('Check the server name, address, arguments and credential format.', { exact: true })).toBeVisible();
    await expect(settings.getByRole('textbox', { name: 'Server address', exact: true })).toHaveValue('https://terminal.example/mcp?token=query-test-value');
    expect(await tauriHost.invoke('console', 'user_mcp_server_list')).toEqual(before);
    expect(tauriHost.getInvocations('user_mcp_server_upsert')[2]?.args).toEqual({
      expected_revision: 1, id: 'user-mcp-server-1', name: 'copilot-tools', harness_id: 'terminal:curated:copilot',
      enabled: true, type: 'http', url: 'https://terminal.example/mcp?token=query-test-value',
    });
    await settings.getByRole('textbox', { name: 'Server address', exact: true }).fill('https://terminal.example/mcp');
    await settings.getByRole('button', { name: 'Save server', exact: true }).click();
    await expect(settings.getByText('Enabled - Copilot - Terminal agent', { exact: true })).toBeVisible();
    const after = await tauriHost.invoke('console', 'user_mcp_server_list') as UserMcpServersSnapshot;
    expect(after.revision).toBe(2);
    expect(after.servers[0]).toMatchObject({ harnessId: 'terminal:curated:copilot', type: 'http', url: 'https://terminal.example/mcp' });
  });

  test('blocks adding servers after a failed list and recovers through Refresh', async ({ page, tauriHost }) => {
    tauriHost.failNext('user_mcp_server_list', { code: 'mcp_settings_unavailable', message: 'private-storage-diagnostic', retryable: true });
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'MCP connections');
    await expect(toasts(page).getByText('Your saved tool settings could not be opened securely. Unlock your device and try again.', { exact: true })).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Add server', exact: true })).toBeDisabled();
    await expect(settings).not.toContainText('private-storage-diagnostic');
    expect(tauriHost.getInvocations('user_mcp_server_upsert')).toHaveLength(0);
    await settings.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(settings.getByRole('button', { name: 'Add server', exact: true })).toBeEnabled();
    await expect(settings.getByText('No tool servers yet', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Add server', exact: true }).click();
    await expect(settings.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(tauriHost.getInvocations('user_mcp_server_upsert')).toHaveLength(0);
  });

  test('resets damaged settings only after confirmation and then allows adding servers', async ({ page, tauriHost }) => {
    tauriHost.failNext('user_mcp_server_list', { code: 'mcp_settings_corrupt', message: 'private-storage-diagnostic', retryable: false });
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'MCP connections');
    await expect(toasts(page).getByText('Your saved tool settings are damaged and cannot be read. Reset them to continue.', { exact: true })).toBeVisible();
    await expect(settings).not.toContainText('private-storage-diagnostic');
    await expect(settings.getByRole('button', { name: 'Add server', exact: true })).toBeDisabled();
    await settings.getByRole('button', { name: 'Reset saved tools', exact: true }).click();
    await settings.getByRole('button', { name: 'Keep settings', exact: true }).click();
    expect(tauriHost.getInvocations('user_mcp_server_reset')).toHaveLength(0);
    await settings.getByRole('button', { name: 'Reset saved tools', exact: true }).click();
    await settings.getByRole('button', { name: 'Confirm reset', exact: true }).click();
    await expect(settings.getByRole('button', { name: 'Add server', exact: true })).toBeEnabled();
    await expect(settings.getByRole('button', { name: 'Reset saved tools', exact: true })).toHaveCount(0);
    expect(tauriHost.getInvocations('user_mcp_server_reset')).toHaveLength(1);
    expect(await tauriHost.invoke('console', 'user_mcp_server_list')).toEqual({ revision: 1, servers: [] });
  });
});
