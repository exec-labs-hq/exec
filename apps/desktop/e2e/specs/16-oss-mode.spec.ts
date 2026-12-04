import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { openSettings } from './support/account-menu.js';

// Self-hosted mode is a build-time switch, so this spec needs the OSS bundle:
//   npm run test:e2e:oss        (sets EXEC_E2E_OSS=1, which builds the bundle with VITE_EXEC_OSS_MODE=true)
test.skip(process.env.EXEC_E2E_OSS !== '1', 'Runs only against the self-hosted bundle (npm run test:e2e:oss).');

const OPENROUTER_KEY = 'sk-or-v1-e2e-openrouter-key-0123';

const settingsOpen = (page: Page) => page.getByRole('heading', { name: 'General', exact: true });

async function openGeneralSettings(page: Page): Promise<void> {
  await openSettings(page);
  await expect(settingsOpen(page)).toBeVisible();
}

/** The onboarding marker is keyed by the principal, so the mode must be known before the page loads. */
const ossFixture = test.extend<{ oss: { host: PlaywrightTauriHost; page: Page } }>({
  oss: async ({ browser, baseURL, attachContext }, use) => {
    const host = new PlaywrightTauriHost({ ossMode: true });
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
    try {
      await attachContext(context, host);
      await use({ host, page: await context.newPage() });
    } finally {
      await context.close();
    }
  },
});

test.describe('Self-hosted (Open-Source) mode end to end', () => {
  ossFixture('boots with the local principal, no sign-in window, and reports its mode', async ({ oss }) => {
    const { page, host: tauriHost } = oss;
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('sync_oss_session').length).toBeGreaterThan(0);
    expect(tauriHost.getInvocations('sync_clerk_session')).toHaveLength(0);
    expect(tauriHost.state.auth.session?.user.id).toBe('user_osslocal');
    // The per-user credential is never the published constant.
    expect(tauriHost.state.auth.session?.token).toMatch(/^[0-9a-f]{64}$/);
    expect(tauriHost.state.auth.session?.token).not.toBe('oss-local-token');
  });

  test('a shell that is not self-hosted is reported on screen, never as a blank window', async ({ page, tauriHost }) => {
    tauriHost.state.ossMode = false;
    await page.goto('/console.html');
    await expect(page.getByTestId('oss-startup-notice')).toContainText('mismatched settings');
  });

  test('first run: skip setup, save just OpenRouter from the dictation step, and keep going', async ({
    browser, baseURL, attachContext,
  }) => {
    const host = new PlaywrightTauriHost({ onboardingCompleted: false, ossMode: true });
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
    try {
      await attachContext(context, host);
      const page = await context.newPage();
      await page.goto('/console.html');
      const dialog = page.locator('dialog.onboarding-dialog');
      const heading = dialog.getByRole('heading', { level: 1 });
      const advance = async (): Promise<void> => {
        const name = dialog.getByLabel('Name', { exact: true });
        if (await name.isVisible().catch(() => false)) await name.fill('Atlas');
        for (const label of ['Get started', 'Continue', 'Continue without keys', 'Skip for now', 'Continue anyway', 'Continue without a bot']) {
          const button = dialog.getByRole('button', { name: label, exact: true });
          if (await expect(button).toBeEnabled({ timeout: 1500 }).then(() => true, () => false)) { await button.click(); return; }
        }
        throw new Error('No way forward on this step');
      };
      const advanceTo = async (title: string): Promise<void> => {
        for (let step = 0; step < 14 && !(await heading.textContent())?.includes(title); step += 1) await advance();
        await expect(heading).toContainText(title);
      };

      await expect(heading).toContainText('Welcome to Exec');
      await advance();
      await expect(heading).toContainText('Connect your AI tools');
      const preview = dialog.locator('aside');
      await expect(preview).toBeVisible();
      await expect(preview).toHaveCSS('background-image', /repeating-linear-gradient\(/);
      const geminiInput = dialog.getByLabel('Google Gemini API key', { exact: true });
      const openrouterInput = dialog.getByLabel('OpenRouter API key', { exact: true });
      const geminiToggle = dialog.getByRole('button', { name: /Add Gemini for live voice/ });
      await expect(openrouterInput).toBeVisible();
      await expect(geminiInput).toBeHidden();
      await geminiToggle.focus();
      await page.keyboard.press('Enter');
      await expect(geminiInput).toBeVisible();
      await page.keyboard.press('Space');
      await expect(geminiInput).toBeHidden();
      await dialog.getByRole('button', { name: 'Continue without keys', exact: true }).click();
      await advanceTo('Dictate anywhere');
      await expect(dialog.getByRole('status').filter({ hasText: 'Add an OpenRouter or Gemini API key to use dictation' })).toBeVisible();

      await dialog.getByRole('button', { name: 'Set up dictation', exact: true }).click();
      await expect(heading).toContainText('Connect your AI tools');
      await openrouterInput.fill(OPENROUTER_KEY);
      await dialog.getByRole('button', { name: 'Save & continue', exact: true }).click();
      await expect(heading).toContainText('Dictate anywhere');
      await expect(dialog.getByRole('button', { name: 'Set up dictation', exact: true })).toBeHidden();
      await advance();
      await dialog.getByRole('button', { name: 'Add Gemini key', exact: true }).click();
      await expect(geminiInput).toBeVisible();
      await geminiInput.fill('AIza-not-saved-01234567');
      await dialog.getByRole('button', { name: 'Show Google Gemini API key' }).click();
      await expect(geminiInput).toHaveAttribute('type', 'text');
      await dialog.getByRole('button', { name: 'Back', exact: true }).click();
      await dialog.getByRole('button', { name: 'Add Gemini key', exact: true }).click();
      await expect(geminiInput).toHaveValue('');
      await expect(geminiInput).toHaveAttribute('type', 'password');
      const saves = host.getInvocations('oss_providers_save');
      expect(saves).toHaveLength(1);
      expect(JSON.stringify(saves[0])).toContain('openrouterApiKey');
      expect(JSON.stringify(saves[0])).not.toContain('geminiApiKey');
      expect(host.getInvocations('oss_providers_save').every((call) => call.webviewLabel === 'console')).toBe(true);
    } finally {
      await context.close();
    }
  });

  ossFixture('Settings > General: save a key, see it masked, cancel a removal, then confirm it', async ({ oss }) => {
    const { page, host: tauriHost } = oss;
    await page.goto('/console.html');
    await openGeneralSettings(page);

    const keyInput = page.getByLabel('OpenRouter API key', { exact: true });
    await keyInput.fill(OPENROUTER_KEY);
    await page.getByRole('button', { name: 'Show OpenRouter API key' }).click();
    await expect(keyInput).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Save OpenRouter API key' }).click();
    await expect(page.getByText(`Configured ****${OPENROUTER_KEY.slice(-4)}`)).toBeVisible();
    await expect(keyInput).toHaveAttribute('type', 'password');
    await expect(keyInput).toHaveValue('');

    await page.getByRole('button', { name: 'Remove OpenRouter API key' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('Remove your OpenRouter API key?');
    await dialog.getByRole('button', { name: 'Keep key' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Remove OpenRouter API key' })).toBeVisible();
    expect(tauriHost.getInvocations('oss_providers_save')).toHaveLength(1);

    await page.getByRole('button', { name: 'Remove OpenRouter API key' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove key', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove OpenRouter API key' })).toHaveCount(0);
    await expect.poll(() => tauriHost.getInvocations('oss_providers_save').length).toBe(2);
  });

  ossFixture('Memory and Generation say an OpenRouter key is needed, and point to General', async ({ oss }) => {
    const { page, host: tauriHost } = oss;
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Memory/ }).first().click();
    await expect(page.getByText('Memory has not been configured')).toBeVisible();

    await tauriHost.emit('console:navigate', { page: 'settings:generation' });
    await expect(page.getByText('OpenRouter API key required').first()).toBeVisible();
    await page.getByRole('button', { name: 'Configure in General' }).click();
    await expect(settingsOpen(page)).toBeVisible();
  });

  ossFixture('Left Control with neither key offers dictation setup, and the voice shortcut offers Gemini', async ({ oss }) => {
    const { page, host: tauriHost } = oss;
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    await tauriHost.emit('dictation:pill', { pill: 'not_configured' });
    await expect(page.getByText('Dictation has not been configured').first()).toBeVisible();
    await page.getByRole('button', { name: 'Open Settings to configure dictation' }).click();
    await expect.poll(() => tauriHost.getInvocations('dictation_action').some((call) => call.args.action === 'open_settings')).toBe(true);
    await tauriHost.emit('oss:open_settings', { section: 'general', provider: 'openrouter' });
    await expect(page.getByLabel('OpenRouter API key', { exact: true })).toBeFocused();

    await tauriHost.emit('console:navigate', { page: 'settings:voice' });
    await page.getByRole('button', { name: 'Add Gemini key', exact: true }).click();
    await expect(page.getByLabel('Google Gemini API key', { exact: true })).toBeFocused();
  });
});
