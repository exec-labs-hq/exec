import type { Page } from '@playwright/test';
import type { HarnessInventoryItem } from '../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalAgentCatalogItem } from '../../ui/platform/tauri/terminal/catalog.js';
import type { HarnessVerifyConnectionResult } from '../../ui/platform/tauri/harness/configuration.js';
import { expect, test } from '../fixtures/test.js';
import { HARNESS_CAPABILITIES } from '../host/harness-task-handlers.js';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';
import { openRecoverySettings } from './recovery-helpers.js';
import { toasts } from '../fixtures/toasts.js';

const CODEX_GUIDE = 'https://developers.openai.com/codex/cli/';

function seedMissingManagedAgent(host: PlaywrightTauriHost): HarnessInventoryItem {
  const item: HarnessInventoryItem = {
    harnessId: 'codex', displayName: 'Codex', tier: 'A', enabled: false,
    detected: false, readiness: 'not_installed', adapterVersion: 'install-e2e',
    installationUrl: CODEX_GUIDE, capabilities: HARNESS_CAPABILITIES,
    configuration: [], models: [],
  };
  host.overrideCommand('harness_inventory', async () => ({ op: 'inventory.refresh', items: [item] }));
  host.overrideCommand('harness_install_agent', async () => undefined);
  return item;
}

async function openManagedAgent(page: Page) {
  await page.goto('/console.html');
  const settings = await openRecoverySettings(page, 'Agents');
  await settings.getByRole('button', { name: 'Codex Version unavailable Not installed', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
  return settings;
}

function expectNoEnablement(host: PlaywrightTauriHost): void {
  expect(host.getInvocations('harness_set_enabled')).toHaveLength(0);
  expect(host.getInvocations('harness_verify_connection')).toHaveLength(0);
  expect(host.getInvocations('terminal_agent_set_enabled')).toHaveLength(0);
}

function verification(item: HarnessInventoryItem, ok: boolean): HarnessVerifyConnectionResult {
  return {
    check: { harnessId: item.harnessId, ok, status: ok ? 'ready' : 'billing_required',
      headline: ok ? 'Test request succeeded' : 'Test request failed',
      message: 'Live connection test result.', latencyMs: 1, checkedAtMs: Date.now() },
    inventory: { op: 'inventory.refresh', items: [item] },
  };
}

test.describe('Settings > Agents: vendor installation', () => {
  test('launches a managed install and discovers completion on window focus while leaving the agent disabled', async ({ page, tauriHost }) => {
    const item = seedMissingManagedAgent(tauriHost);
    const settings = await openManagedAgent(page);
    await settings.getByRole('button', { name: 'Install', exact: true }).click();

    await expect(settings.getByText('Installing the latest Codex', { exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('harness_install_agent').map(call => call.args)).toEqual([{ harness_id: 'codex' }]);
    await expect(settings.getByRole('button', { name: 'Install', exact: true })).toBeDisabled();
    await expect(settings.getByRole('button', { name: 'Enable', exact: true })).toHaveCount(0);
    expectNoEnablement(tauriHost);

    item.detected = true;
    item.readiness = 'ready';
    item.version = '1.0.0';
    const before = tauriHost.getInvocations('harness_inventory').filter(call => call.args.harness_id === 'codex').length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => tauriHost.getInvocations('harness_inventory').filter(call => call.args.harness_id === 'codex').length).toBeGreaterThan(before);
    await expect(settings.getByText('Installing the latest Codex', { exact: true })).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Install', exact: true })).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Enable', exact: true })).toBeVisible();
    await expect(settings.getByText('Disabled', { exact: true })).toBeVisible();
    expect(item.enabled).toBe(false);
    expectNoEnablement(tauriHost);
    expect(tauriHost.getOpenedExternalUrls()).toEqual([]);
  });

  for (const failure of [
    { code: 'harness_install_launch_failed', message: 'Could not start the install. Try again.' },
    { code: 'harness_install_download_failed', message: 'Could not download the vendor installer. Check your connection and try again.' },
    { code: 'harness_install_terminal_denied', message: 'Allow Exec to control Terminal in System Settings > Privacy & Security > Automation, then try again.' },
  ]) {
    test(`${failure.code} shows recovery advice and allows another install attempt`, async ({ page, tauriHost }) => {
      seedMissingManagedAgent(tauriHost);
      tauriHost.failNext('harness_install_agent', { code: failure.code, message: 'Native install failure', retryable: true });
      const settings = await openManagedAgent(page);
      await settings.getByRole('button', { name: 'Install', exact: true }).click();

      await expect(toasts(page).getByText(failure.message, { exact: true })).toBeVisible();
      await expect(settings.getByText('Installing the latest Codex', { exact: true })).toHaveCount(0);
      await expect(settings.getByRole('button', { name: 'Install', exact: true })).toBeEnabled();
      expectNoEnablement(tauriHost);

      // The top-end toast covers the header Install control until it is dismissed.
      await toasts(page).getByRole('button', { name: /Dismiss/ }).click();
      await settings.getByRole('button', { name: 'Install', exact: true }).click();
      await expect(settings.getByText(failure.message, { exact: true })).toHaveCount(0);
      await expect(settings.getByText('Installing the latest Codex', { exact: true })).toBeVisible();
      expect(tauriHost.getInvocations('harness_install_agent')).toHaveLength(2);
      expect(tauriHost.getOpenedExternalUrls()).toEqual([]);
      expectNoEnablement(tauriHost);
    });
  }

  test('opens the vendor guide when native installation is unavailable', async ({ page, tauriHost }) => {
    seedMissingManagedAgent(tauriHost);
    tauriHost.failNext('harness_install_agent', {
      code: 'harness_install_unavailable', message: 'Installation is unavailable here.', retryable: false,
    });
    const settings = await openManagedAgent(page);
    await settings.getByRole('button', { name: 'Install', exact: true }).click();
    await expect.poll(() => tauriHost.getOpenedExternalUrls()).toEqual([CODEX_GUIDE]);
    await expect(settings.getByText('Installing the latest Codex', { exact: true })).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Install', exact: true })).toBeEnabled();
    expectNoEnablement(tauriHost);
  });

  test('installs curated Droid using its full terminal identity and discovers it without enabling it', async ({ page, tauriHost }) => {
    const droid: TerminalAgentCatalogItem = {
      id: 'terminal:curated:droid', experience: 'terminal', source: 'curated',
      displayName: 'Droid', description: 'Factory terminal coding agent.', icon: 'droid', order: 1,
      enabled: false, readiness: 'not_installed', reason: 'not_found', version: null,
      installationUrl: 'https://docs.factory.ai/cli/getting-started/quickstart',
      acceptsLaunchPrompt: true, canWriteLessons: true,
      terminal: {
        startsAs: 'droid', found: false, location: null, program: 'droid',
        launchArgs: [], probeArgs: ['--version'], editable: false,
      },
    };
    tauriHost.overrideCommand('terminal_agent_catalog', async () => ({ revision: 1, items: [droid] }));
    tauriHost.overrideCommand('harness_install_agent', async () => undefined);
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'Agents');
    await settings.getByRole('button', { name: /^Droid, Terminal agent,/ }).click();
    await settings.getByRole('button', { name: 'Install', exact: true }).click();

    await expect(settings.getByText('Installing the latest Droid', { exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('harness_install_agent').map(call => call.args)).toEqual([{ harness_id: 'terminal:curated:droid' }]);
    await expect(settings.getByRole('button', { name: 'Off', exact: true })).toBeVisible();
    expectNoEnablement(tauriHost);

    droid.terminal.found = true;
    droid.terminal.location = '/opt/homebrew/bin/droid';
    droid.readiness = 'ready';
    droid.reason = null;
    const before = tauriHost.getInvocations('terminal_agent_catalog').length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => tauriHost.getInvocations('terminal_agent_catalog').length).toBeGreaterThan(before);
    await expect(settings.getByText('Installing the latest Droid', { exact: true })).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Install', exact: true })).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Open guide', exact: true })).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Off', exact: true })).toBeVisible();
    expect(droid.enabled).toBe(false);
    expectNoEnablement(tauriHost);
  });
  test('Check again tests the live connection before committing enablement', async ({ page, tauriHost }) => {
    const item = seedMissingManagedAgent(tauriHost);
    let finish!: () => void;
    tauriHost.overrideCommand('harness_verify_connection', async () => {
      await new Promise<void>(resolve => { finish = resolve; });
      item.detected = true;
      item.readiness = 'ready';
      return verification(item, true);
    });
    tauriHost.overrideCommand('harness_set_enabled', async args => {
      item.enabled = Boolean(args.enabled);
      return { op: 'inventory.refresh', items: [item] };
    });
    const settings = await openManagedAgent(page);
    await settings.getByRole('button', { name: 'Install', exact: true }).click();
    await settings.getByRole('button', { name: 'Check again', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('harness_verify_connection').length).toBe(1);
    expect(tauriHost.getInvocations('harness_verify_connection')[0]?.args).toEqual({ harness_id: 'codex', enable_on_success: false });
    expect(tauriHost.getInvocations('harness_set_enabled')).toHaveLength(0);
    await expect(settings.getByRole('button', { name: 'Testing connection', exact: true })).toBeDisabled();
    await expect(settings.getByRole('button', { name: 'Stop checking', exact: true })).toBeDisabled();
    finish();
    await expect(settings.getByRole('button', { name: 'Disable', exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('harness_set_enabled').map(call => call.args)).toEqual([{ harness_id: 'codex', enabled: true }]);
    expect(item.enabled).toBe(true);
  });

  test('Check again leaves enablement off when the live connection test fails', async ({ page, tauriHost }) => {
    const item = seedMissingManagedAgent(tauriHost);
    tauriHost.overrideCommand('harness_verify_connection', async () => {
      item.detected = true;
      item.readiness = 'ready';
      return verification(item, false);
    });
    const settings = await openManagedAgent(page);
    await settings.getByRole('button', { name: 'Install', exact: true }).click();
    await settings.getByRole('button', { name: 'Check again', exact: true }).click();
    await expect(settings.getByText('Test request failed', { exact: true })).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Enable', exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('harness_set_enabled')).toHaveLength(0);
    expect(tauriHost.getInvocations('terminal_agent_set_enabled')).toHaveLength(0);
    expect(item.enabled).toBe(false);
  });
});
