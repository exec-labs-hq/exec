import { expect, test } from '../fixtures/test.js';
import { openRecoverySettings } from './recovery-helpers.js';

test.describe('Settings Overlay: General, Agents, Generation, Orchestration, Skills, Memory, Browser, Permissions & Privacy', () => {
  test('cancels and confirms Archive deletion using the selected bot identity', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'Archive');
    await settings.getByRole('radio', { name: 'Bots', exact: true }).click();
    await expect(settings.getByText('Old migration draft', { exact: true })).toBeVisible();
    await expect(settings.getByText('Archived Prototype', { exact: true })).toHaveCount(0);
    await settings.getByRole('button', { name: 'Delete Old migration draft', exact: true }).click();
    const confirmation = page.getByRole('alertdialog', { name: 'Delete archived bot?', exact: true });
    await expect(confirmation).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(confirmation).toBeHidden();
    await expect(settings).toBeVisible();
    expect(tauriHost.getInvocations('start_delete_archived_task')).toHaveLength(0);
    await settings.getByRole('button', { name: 'Delete Old migration draft', exact: true }).click();
    await confirmation.getByRole('button', { name: 'Delete bot', exact: true }).click();
    await expect(confirmation).toBeHidden();
    await expect(settings.getByText('Old migration draft', { exact: true })).toHaveCount(0);
    expect(tauriHost.getInvocations('start_delete_archived_task')[0]?.args).toEqual({ conversation_id: 'task-conv-archived' });
    expect(tauriHost.state.tasks.some((task) => task.conversationId === 'task-conv-archived')).toBe(false);
    await settings.getByRole('radio', { name: 'Projects', exact: true }).click();
    await expect(settings.getByText('Archived Prototype', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Unarchive Archived Prototype', exact: true }).click();
    await expect(settings.getByText('Archived Prototype', { exact: true })).toHaveCount(0);
    expect(tauriHost.getInvocations('start_restore_archived_worktree')[0]?.args).toEqual({ thread_id: 'wt-archived' });
    expect(tauriHost.state.workspace.threads.find((thread) => thread.id === 'wt-archived')?.state).toBe('active');
  });

  test('opens Browser dialogs, imports the chosen profile and clears history while retaining saved passwords', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'Browser Control');
    await settings.getByRole('button', { name: 'Import', exact: true }).click();
    const importing = page.getByRole('dialog', { name: 'Import from your browser', exact: true });
    await expect(importing.getByRole('radio', { name: /Person 1/ })).toBeChecked();
    await importing.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(importing).toBeHidden();
    expect(tauriHost.getInvocations('browser_import')[0]?.args).toEqual({
      request: { profilePath: '/mock/Chrome/Default', cookies: true, passwords: true, history: true },
    });
    await settings.getByRole('button', { name: 'View', exact: true }).click();
    const history = page.getByRole('dialog', { name: 'History', exact: true });
    await expect(history.getByText('Exec Documentation', { exact: true })).toBeVisible();
    await history.getByRole('button', { name: 'Done', exact: true }).click();
    await settings.getByRole('button', { name: 'Clear', exact: true }).click();
    const clear = page.getByRole('alertdialog', { name: 'Clear browsing data?', exact: true });
    await expect(clear).toBeVisible();
    await clear.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(clear).toBeHidden();
    expect(tauriHost.getInvocations('browser_clear_data')).toHaveLength(0);
    await settings.getByRole('button', { name: 'Clear', exact: true }).click();
    await clear.getByRole('button', { name: 'Clear data', exact: true }).click();
    await expect(clear).toBeHidden();
    await expect(settings.getByText('Cleared', { exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('browser_clear_data')).toHaveLength(1);
    await settings.getByRole('button', { name: 'View', exact: true }).click();
    await expect(history.getByText('No history yet.', { exact: true })).toBeVisible();
    await history.getByRole('button', { name: 'Done', exact: true }).click();
    await settings.getByRole('button', { name: 'Manage', exact: true }).click();
    const passwords = page.getByRole('dialog', { name: 'Saved passwords', exact: true });
    await expect(passwords.getByText('ada@exec.test', { exact: true })).toBeVisible();
    await passwords.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(settings).toBeVisible();
  });

  test('navigates across every Settings tab and returns to the workspace', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    await page.getByRole('button', { name: 'Settings' }).click();
    const settingsRegion = page.getByRole('region', { name: 'Settings' });
    await expect(settingsRegion).toBeVisible();
    await expect(settingsRegion.getByRole('heading', { name: 'General', exact: true })).toBeVisible();

    // Agents tab
    await settingsRegion.getByRole('tab', { name: 'Agents', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('harness_inventory').length).toBeGreaterThan(0);

    await settingsRegion.getByRole('tab', { name: 'MCP connections', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'MCP connections', exact: true })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('user_mcp_server_list').length).toBeGreaterThan(0);
    await settingsRegion.getByRole('radio', { name: 'Exec in other apps', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('mcp_client_list').length).toBeGreaterThan(0);

    // Generation tab
    await settingsRegion.getByRole('tab', { name: 'Generation', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: /Image & Video|Generation/i }).first()).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('studio_image_models').length).toBeGreaterThan(0);

    // Orchestration tab
    await settingsRegion.getByRole('tab', { name: 'Orchestration', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'Orchestration', exact: true })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('orchestration_get_settings').length).toBeGreaterThan(0);
    await expect.poll(() => tauriHost.getInvocations('orchestration_builtin_roles').length).toBeGreaterThan(0);

    // Skills tab
    await settingsRegion.getByRole('tab', { name: 'Skills', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('orchestration_list_all_skills').length).toBeGreaterThan(0);

    // Memory tab
    await settingsRegion.getByRole('tab', { name: 'Memory', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'Memory', exact: true })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('memory_settings_get').length).toBeGreaterThan(0);

    // Browser Control tab
    await settingsRegion.getByRole('tab', { name: 'Browser Control', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: /Browser/i }).first()).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('browser_profiles').length).toBeGreaterThan(0);

    // Permissions tab
    await settingsRegion.getByRole('tab', { name: 'Permissions', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'Permissions', exact: true })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('permission_status').length).toBeGreaterThan(0);

    // Privacy & Data tab
    await settingsRegion.getByRole('tab', { name: 'Privacy & Data', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'Privacy & Data', exact: true })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('storage_usage').length).toBeGreaterThan(0);

    // Archive tab
    await settingsRegion.getByRole('tab', { name: 'Archive', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    await expect(settingsRegion.getByText('Old migration draft').first()).toBeVisible();

    // Close SettingsOverlay via titlebar button
    await page.getByRole('button', { name: 'Close settings' }).click();
    await expect(settingsRegion).toBeHidden();
  });

  test('opens Clerk UserProfile modal from Account settings and manages Organization members & invitations', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: 'Settings' }).click();
    const settingsRegion = page.getByRole('region', { name: 'Settings' });

    const manageAccountBtn = settingsRegion.getByRole('button', { name: 'Manage account' });
    await expect(manageAccountBtn).toBeVisible();
    await manageAccountBtn.click();

    const clerkModal = page.getByRole('dialog', { name: 'Account profile' });
    await expect(clerkModal).toBeVisible();
    await page.getByTestId('close-clerk-modal').click();
    await expect(clerkModal).toBeHidden();

    // Invite team member
    const inviteInput = settingsRegion.getByRole('textbox', { name: 'Email addresses to invite' });
    await inviteInput.fill('dijkstra@exec.test');
    await settingsRegion.getByRole('button', { name: 'Invite', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('organization_invite').length).toBe(1);

    // Revoke pending invitation
    const revokeBtn = settingsRegion.getByRole('button', { name: 'Revoke' }).first();
    await revokeBtn.click();
    await expect.poll(() => tauriHost.getInvocations('organization_invitation_revoke').length).toBe(1);
  });

  test('mutates General, Delegation and Memory settings and reads them after reopening', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page);
    const workspace = settings.getByRole('region', { name: 'Workspace', exact: true });
    await workspace.getByRole('button', { name: 'Edit', exact: true }).click();
    await settings.getByRole('textbox', { name: 'Workspace name' }).fill('Recovery Engineering');
    await workspace.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('organization_update').length).toBe(1);
    expect(tauriHost.getInvocations('organization_update')[0]?.args).toMatchObject({
      organization_id: 'org_acme123', name: 'Recovery Engineering',
    });
    await expect(workspace.getByText('Recovery Engineering', { exact: true })).toBeVisible();

    await settings.getByRole('tab', { name: 'Orchestration', exact: true }).click();
    const delegation = settings.getByRole('radiogroup', { name: 'Delegation enabled' });
    await expect(delegation.getByRole('radio', { name: 'On', exact: true })).toBeChecked();
    await delegation.getByRole('radio', { name: 'Off', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('orchestration_update_settings').length).toBe(1);
    expect(tauriHost.getInvocations('orchestration_update_settings')[0]?.args).toMatchObject({
      settings: { delegationEnabled: false },
    });

    await settings.getByRole('tab', { name: 'Memory', exact: true }).click();
    const writer = settings.getByRole('combobox', { name: 'Coding agent 1' });
    await expect(writer.locator('option[value="claude_code"]')).toBeAttached();
    await writer.selectOption('claude_code');
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('memory_settings_update').length).toBe(1);
    expect(tauriHost.getInvocations('memory_settings_update')[0]?.args).toMatchObject({
      patch: { writer_route: { candidates: [{ interface_mode: 'managed', harness_id: 'claude_code' }] } },
    });
    await page.getByRole('button', { name: 'Close settings' }).click();
    await openRecoverySettings(page, 'Memory');
    await expect(settings.getByRole('combobox', { name: 'Coding agent 1' })).toHaveValue('claude_code');
    await settings.getByRole('tab', { name: 'Orchestration', exact: true }).click();
    await expect(settings.getByRole('radiogroup', { name: 'Delegation enabled' }).getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
    await settings.getByRole('tab', { name: 'General', exact: true }).click();
    await expect(settings.getByRole('region', { name: 'Workspace', exact: true }).getByText('Recovery Engineering', { exact: true })).toBeVisible();
  });

  test('opts into backups, saves the schedule, and confirms before removing older backups', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'Privacy & Data');
    const backups = settings.getByRole('switch', { name: 'Automatic backups' });
    const frequency = settings.getByRole('combobox', { name: 'Backup frequency' });
    await expect(backups).toBeVisible();
    await expect(backups).not.toBeChecked();
    await expect(frequency).toBeHidden();
    await backups.focus();
    await backups.press('Space');
    await expect(backups).toBeChecked();
    await expect(frequency).toHaveValue('30');
    await expect(frequency.getByRole('option')).toHaveCount(12);
    await expect(frequency.getByRole('option', { name: 'Every 360 days' })).toBeAttached();
    await frequency.selectOption('90');
    await expect(frequency).toHaveValue('90');
    await expect(backups).toBeEnabled();
    await backups.press('Space');
    await expect(frequency).toBeHidden();
    await expect(backups).toBeEnabled();
    await backups.press('Space');
    await expect(frequency).toHaveValue('90');
    expect(tauriHost.getInvocations('storage_set_backup_preferences').map(({ args }) => args)).toEqual([
      { enabled: true }, { interval_days: 90 }, { enabled: false }, { enabled: true },
    ]);
    await page.getByRole('button', { name: 'Close settings', exact: true }).click();
    await openRecoverySettings(page, 'Privacy & Data');
    await expect(frequency).toHaveValue('90');

    const reclaim = settings.getByRole('button', { name: 'Reclaim', exact: true });
    const confirmation = page.getByRole('alertdialog', { name: 'Remove older backups?', exact: true });
    await reclaim.click();
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(confirmation).toBeHidden();
    expect(tauriHost.getInvocations('storage_reclaim')).toHaveLength(0);
    await reclaim.click();
    await confirmation.getByRole('button', { name: 'Remove older backups', exact: true }).click();
    await expect(confirmation).toBeHidden();
    expect(tauriHost.getInvocations('storage_reclaim')).toHaveLength(1);
  });

  test('closes the backup confirmation and shows the error when removal fails', async ({ page, tauriHost }) => {
    tauriHost.failNext('storage_reclaim', {
      code: 'storage_reclaim_failed',
      message: 'Internal storage details',
      retryable: false,
    });
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'Privacy & Data');
    const reclaim = settings.getByRole('button', { name: 'Reclaim', exact: true });
    await reclaim.click();
    const confirmation = page.getByRole('alertdialog', { name: 'Remove older backups?', exact: true });
    await confirmation.getByRole('button', { name: 'Remove older backups', exact: true }).click();
    await expect(confirmation).toBeHidden();
    await expect(reclaim).toBeEnabled();
    await expect(page.getByText('Could not remove older backups. Try again.', { exact: true })).toBeVisible();
  });

  test('persists explicit Privacy sharing choices and keeps Settings open when Escape dismisses its dialog', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'Privacy & Data');
    await settings.getByRole('button', { name: 'Enable', exact: true }).first().click();
    const dialog = page.getByRole('alertdialog', { name: 'Help improve Exec with exec-monorepo?' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(settings).toBeVisible();
    expect(tauriHost.getInvocations('collection_enable_repository_sharing')).toHaveLength(0);
    await settings.getByRole('button', { name: 'Enable', exact: true }).first().click();
    await dialog.getByRole('button', { name: 'Enable sharing', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(tauriHost.getInvocations('collection_enable_repository_sharing')[0]?.args).toEqual({ repository_id: 'repo-1' });
    await expect(settings.getByText('Sharing enabled', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close settings' }).click();
    await openRecoverySettings(page, 'Privacy & Data');
    await expect(settings.getByText('Sharing enabled', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Manage', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Stop sharing exec-monorepo?' }).getByRole('button', { name: 'Stop sharing', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('collection_disable_repository_sharing').length).toBe(1);
    expect(tauriHost.getInvocations('collection_disable_repository_sharing')[0]?.args).toEqual({ repository_id: 'repo-1' });
    await expect(settings.getByText('Sharing enabled', { exact: true })).toBeHidden();
    await expect(settings.getByText('Local only', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
  });
});
