import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { openSettings } from './support/account-menu.js';

// Self-hosted mode is a build-time switch, so this spec needs the OSS bundle:
//   npm run test:e2e:oss        (sets EXEC_E2E_OSS=1, which builds the bundle with VITE_EXEC_OSS_MODE=true)
test.skip(process.env.EXEC_E2E_OSS !== '1', 'Runs only against the self-hosted bundle (npm run test:e2e:oss).');

const GEMINI_KEY = 'AIzaSyE2eGeminiKey0123456789';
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

  test('first run: skip the keys, jump back from a practice step, save a key, and keep going', async ({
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
        for (const label of ['Get started', 'Continue', 'Skip for now', 'Continue anyway', 'Continue without a bot']) {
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
      await expect(heading).toContainText('Connect your API keys');
      await advance(); // Skip: the keys are optional.
      await advanceTo('Dictate anywhere');
      await expect(dialog.getByRole('status').filter({ hasText: 'Add your Gemini API key to turn on live speech' })).toBeVisible();

      // One accessible button returns to the keys step, however far along the person is.
      await dialog.getByRole('button', { name: 'Connect your API keys', exact: true }).click();
      await expect(heading).toContainText('Connect your API keys');
      await dialog.getByRole('textbox', { name: 'Google Gemini API key' }).fill(GEMINI_KEY);
      await dialog.getByRole('button', { name: 'Save & continue', exact: true }).click();
      await expect(heading).not.toContainText('Connect your API keys');
      const saves = host.getInvocations('oss_providers_save');
      expect(saves).toHaveLength(1);
      expect(JSON.stringify(saves[0])).toContain('geminiApiKey');
      expect(host.getInvocations('oss_providers_save').every((call) => call.webviewLabel === 'console')).toBe(true);
    } finally {
      await context.close();
    }
  });

  ossFixture('Settings > General: save a key, see it masked, cancel a removal, then confirm it', async ({ oss }) => {
    const { page, host: tauriHost } = oss;
    await page.goto('/console.html');
    await openGeneralSettings(page);

    await page.locator('#oss-provider-key-openrouter').fill(OPENROUTER_KEY);
    await page.getByRole('button', { name: 'Save OpenRouter API key' }).click();
    await expect(page.getByText(`Configured ****${OPENROUTER_KEY.slice(-4)}`)).toBeVisible();
    // The field never echoes the secret, and the mask never exposes a short key.
    await expect(page.getByText(OPENROUTER_KEY)).toHaveCount(0);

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

  ossFixture('Left Control without a Gemini key shows the dictation notice, and a dismiss ends it', async ({ oss }) => {
    const { page, host: tauriHost } = oss;
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    await tauriHost.emit('dictation:pill', { pill: 'not_configured' });
    await expect(page.getByText('Dictation has not been configured').first()).toBeVisible();
    await page.getByRole('button', { name: /dismiss/i }).first().click();
    await expect.poll(() => tauriHost.getInvocations('dictation_action').length).toBeGreaterThan(0);
  });
});
