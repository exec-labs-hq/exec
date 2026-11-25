import { expect, test } from '../fixtures/test.js';
import { appendWorker } from '../host/orchestration-stop.js';
import { openSeededWorkspace } from './support/open-workspace.js';
import { AGENTS_TRIGGER } from './support/orchestration-context.js';
import { seedManagedTree } from './support/orchestration-tree.js';
import { toasts } from '../fixtures/toasts.js';
import { chooseAccountItem } from './support/account-menu.js';

test.describe('Orchestration Context Bar, Delegation Tree, Stop Worker & Usage Dashboard', () => {
  test('renders OrchestrationContextBar, opens the agents panel, and stops the work with the previewed tree_version', async ({
    page,
    tauriHost,
  }) => {
    seedManagedTree(tauriHost);
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');

    const contextRegion = page.getByRole('region', { name: 'Orchestration context' });
    await expect(contextRegion).toBeVisible();
    const agents = contextRegion.getByRole('button', { name: AGENTS_TRIGGER });
    await agents.focus();
    await agents.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Agents' }).getByText('Verify auth module', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');

    await contextRegion.getByRole('button', { name: 'Stop all work' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop this coordinated work?' });
    await expect(dialog.getByText('This will stop the root orchestrator and 1 active worker.')).toBeVisible();
    expect(tauriHost.getInvocations('orchestration_stop_preview')).toHaveLength(1);

    await dialog.getByRole('button', { name: 'Stop all work' }).click();
    await expect.poll(() => tauriHost.getInvocations('orchestration_stop_scope').length).toBe(1);
    expect(tauriHost.getInvocations('orchestration_stop_scope')[0]!.args).toEqual({
      worker_id: 'worker-root', tree_version: 'tv-1',
    });
    await expect(dialog).toHaveCount(0);
    expect(tauriHost.state.orchestration.threadRun.workers.map((w) => w.liveness)).toEqual(['stopped', 'stopped']);
    await expect(contextRegion.getByRole('button', { name: 'Stop all work' })).toHaveCount(0);
  });

  test('recovers from a stale tree_version when a worker spawns between preview and confirm', async ({
    page,
    tauriHost,
  }) => {
    const { child } = seedManagedTree(tauriHost);
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');

    const contextRegion = page.getByRole('region', { name: 'Orchestration context' });
    await contextRegion.getByRole('button', { name: 'Stop all work' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop this coordinated work?' });
    await expect(dialog.getByText('1 active worker.')).toBeVisible();

    appendWorker(tauriHost.state.orchestration, { ...structuredClone(child), id: 'worker-2', title: 'Late worker' });
    await dialog.getByRole('button', { name: 'Stop all work' }).click();

    await expect.poll(() => tauriHost.getInvocations('orchestration_stop_scope').length).toBe(1);
    expect(tauriHost.getInvocations('orchestration_stop_scope')[0]!.args).toMatchObject({ tree_version: 'tv-1' });
    await expect(toasts(page).getByRole('alert')).toHaveText('The work changed. Review the current affected work before stopping.');
    await expect(dialog.getByText('This will stop the root orchestrator and 2 active workers.')).toBeVisible();
    expect(tauriHost.getInvocations('orchestration_stop_preview')).toHaveLength(2);
    expect(tauriHost.state.orchestration.threadRun.workers.every((w) => w.liveness === 'working')).toBe(true);

    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => tauriHost.getInvocations('orchestration_stop_scope').length).toBe(2);
    expect(tauriHost.getInvocations('orchestration_stop_scope')[1]!.args).toEqual({
      worker_id: 'worker-root', tree_version: 'tv-2',
    });
    await expect(dialog).toHaveCount(0);
    expect(tauriHost.state.orchestration.threadRun.workers.map((w) => w.liveness)).toEqual(['stopped', 'stopped', 'stopped']);
    await expect(contextRegion.getByRole('button', { name: 'Stop all work' })).toHaveCount(0);
  });

  test('a failed stop preview opens no dialog and the Stop action can be retried', async ({ page, tauriHost }) => {
    seedManagedTree(tauriHost);
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');

    const stop = page.getByRole('region', { name: 'Orchestration context' }).getByRole('button', { name: 'Stop all work' });
    tauriHost.failNext('orchestration_stop_preview', { code: 'internal', message: 'boom', retryable: true });
    await stop.click();
    await expect.poll(() => tauriHost.getInvocations('orchestration_stop_preview').length).toBe(1);
    await expect(page.getByRole('dialog', { name: 'Stop this coordinated work?' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Check affected work again' }).click();
    await expect(page.getByRole('dialog', { name: 'Stop this coordinated work?' })).toBeVisible();
    expect(tauriHost.getInvocations('orchestration_stop_preview')).toHaveLength(2);
  });

  test('opens Usage dashboard from the account menu, switches time period, and refreshes usage report', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    await chooseAccountItem(page, 'Usage');
    const settingsRegion = page.getByRole('region', { name: 'Settings' });
    await expect(settingsRegion).toBeVisible();
    await expect(settingsRegion.getByRole('heading', { name: 'Usage', exact: true })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('coding_harness_usage_report').length).toBeGreaterThan(0);

    const reportCalls = () => tauriHost.getInvocations('coding_harness_usage_report');
    expect(reportCalls()[0]!.args).toEqual({ lookback_days: 30 });
    await expect(settingsRegion.getByText('99K').first()).toBeVisible();

    const period = settingsRegion.getByRole('radiogroup', { name: 'Usage period' });
    await period.getByRole('radio', { name: '7 days' }).click();
    await expect(period.getByRole('radio', { name: '7 days' })).toBeChecked();
    await expect.poll(() => reportCalls().at(-1)?.args).toEqual({ lookback_days: 7 });
    await period.getByRole('radio', { name: '90 days' }).click();
    await expect.poll(() => reportCalls().at(-1)?.args).toEqual({ lookback_days: 90 });

    await settingsRegion.getByRole('radio', { name: 'Models' }).click();
    await expect(settingsRegion.getByText(/gpt-5\.2-codex/i).first()).toBeVisible();

    const before = reportCalls().length;
    await settingsRegion.getByRole('button', { name: 'Refresh' }).click();
    await expect.poll(() => reportCalls().length).toBeGreaterThan(before);
    expect(reportCalls().at(-1)!.args).toEqual({ lookback_days: 90 });
  });

  test('resumes an external agent session in its terminal using the native ticket', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    const rail = page.getByRole('button', { name: 'Toggle files panel' });
    if ((await rail.getAttribute('aria-pressed')) === 'false') await rail.click();
    await page.getByRole('button', { name: 'Agent sessions', exact: true }).click();
    await page.getByRole('button', { name: 'More actions for Refactor database connection pool' }).click();
    await page.getByRole('menuitem', { name: 'Resume', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('agent_session_resume').length).toBe(1);
    expect(tauriHost.getInvocations('agent_session_resume')[0]!.args).toMatchObject({
      repository_id: 'repo-1', session_id: 'ext-sess-1', thread_id: 'wt-main',
    });
    await expect.poll(() => tauriHost.getInvocations('pty_create_agent_session').length).toBe(1);
    expect(tauriHost.getInvocations('pty_create_agent_session')[0]!.args.ticket_id).toBe('ticket_ext-sess-1');
    await expect(page.getByRole('tab', { name: /Codex CLI.*terminal/i })).toBeVisible();
  });

  test('forks an external session into a managed chat and submits its continuation ticket', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    const rail = page.getByRole('button', { name: 'Toggle files panel' });
    if ((await rail.getAttribute('aria-pressed')) === 'false') await rail.click();
    await page.getByRole('button', { name: 'Agent sessions', exact: true }).click();
    await page.getByRole('button', { name: 'More actions for Refactor database connection pool' }).click();
    await page.getByRole('menuitem', { name: 'Fork session', exact: true }).click();
    const choose = page.getByRole('dialog', { name: 'Fork session', exact: true });
    await choose.getByRole('button', { name: 'Codex', exact: true }).click();
    await page.getByRole('dialog', { name: 'Fork with Codex?' }).getByRole('button', { name: 'Fork', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('agent_session_continue').length).toBe(1);
    expect(tauriHost.getInvocations('agent_session_continue')[0]!.args).toMatchObject({
      repository_id: 'repo-1', session_id: 'ext-sess-1', destination_agent_id: 'chat:codex', thread_id: 'wt-main',
    });
    await expect.poll(() => tauriHost.getInvocations('harness_session_send').length).toBe(1);
    const send = tauriHost.getInvocations('harness_session_send')[0]!.args;
    expect(send.display_text).toBe('Continue work from prior session ext-sess-1.');
    expect(send.continuation_ticket).toBe('cont_ext-sess-1');
    await expect(page.getByRole('tab', { name: /Continue work from prior session/ })).toBeVisible();
  });


  test('opens a delegated worker chat and navigates back through its parent link', async ({ page, tauriHost }) => {
    seedManagedTree(tauriHost);
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    const context = page.getByRole('region', { name: 'Orchestration context' });
    await context.getByRole('button', { name: AGENTS_TRIGGER }).click();
    await page.getByRole('dialog', { name: 'Agents' }).getByText('Verify auth module', { exact: true }).click();
    const tabs = page.getByRole('tablist', { name: 'Open chats and files' }).first();
    await expect(tabs.getByRole('tab', { selected: true })).toContainText('Verify auth module');
    await context.getByRole('button', { name: 'Open parent Playwright Integration' }).click();
    await expect(tabs.getByRole('tab', { selected: true })).toContainText('Playwright Integration');
  });

  test('reopens a terminal worker from the agents panel on its same running session', async ({ page, tauriHost }) => {
    const { child } = seedManagedTree(tauriHost);
    Object.assign(child, { interfaceMode: 'terminal', conversationId: null, terminalSlotId: 'pty-worker-1' });
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    const tabs = page.getByRole('tablist', { name: 'Open chats and files' }).first();
    await tabs.getByRole('tab', { name: /Verify auth module/ }).click();
    await expect.poll(() => tauriHost.getInvocations('pty_resize').length).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Close Verify auth module', exact: true }).click();
    await expect(tabs.getByRole('tab', { name: /Verify auth module/ })).toHaveCount(0);
    // Closing a view must not end the worker the run is still supervising.
    expect(tauriHost.getInvocations('pty_close')).toHaveLength(0);

    await page.getByRole('region', { name: 'Orchestration context' }).getByRole('button', { name: AGENTS_TRIGGER }).click();
    await page.getByRole('dialog', { name: 'Agents' }).getByRole('treeitem', { name: /Verify auth module/ }).click();
    await expect(tabs.getByRole('tab', { selected: true })).toContainText('Verify auth module');
    // The same running terminal is shown again; no new one is ever created or ended.
    expect(tauriHost.getInvocations('pty_close')).toHaveLength(0);
    for (const created of ['pty_create', 'pty_create_agent', 'pty_create_agent_session']) {
      expect(tauriHost.getInvocations(created)).toHaveLength(0);
    }
  });

  test('continues an automatically paused run through its native wake command', async ({ page, tauriHost }) => {
    const { root, child } = seedManagedTree(tauriHost);
    Object.assign(root, { liveness: 'stopped', statusState: 'completed' });
    Object.assign(child, { liveness: 'stopped', statusState: 'completed' });
    Object.assign(tauriHost.state.orchestration.threadRun, { wakesPausedAtMs: tauriHost.state.nowMs });
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    const context = page.getByRole('region', { name: 'Orchestration context' });
    await context.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('run_resume_wakes').length).toBe(1);
    expect(tauriHost.getInvocations('run_resume_wakes')[0]!.args).toEqual({
      run_id: tauriHost.state.orchestration.threadRun.runId, thread_id: 'wt-main',
    });
    await expect(context.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
    expect(tauriHost.state.orchestration.threadRun.wakesPausedAtMs).toBeNull();
  });

});
