import { expect, test } from '../fixtures/test.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

test('early onboarding previews are distinct and interactive at the minimum window size', async ({ browser, baseURL, attachContext }) => {
  const host = new PlaywrightTauriHost({ onboardingCompleted: false });
  const context = await browser.newContext({
    baseURL, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1040, height: 680 },
  });
  try {
    await attachContext(context, host);
    const page = await context.newPage();
    await page.goto('/console.html');

    const dialog = page.locator('dialog.onboarding-dialog');
    const preview = dialog.locator('aside');
    await expect(preview.getByText('Start from scratch', { exact: true })).toBeInViewport();
    await expect(preview.getByText('Release notes', { exact: true })).toBeInViewport();
    await dialog.getByRole('button', { name: 'Get started', exact: true }).click();

    await expect(dialog.getByRole('heading', { name: 'Allow access', level: 1, exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Open Microphone permission', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Open Accessibility permission', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Open Input Monitoring permission', exact: true })).toBeVisible();
    await expect(dialog.locator('section').getByText('Granted', { exact: true })).toHaveCount(3);
    await expect(dialog.locator('section').getByText('Checking', { exact: true })).toHaveCount(0);
    await expect(preview.getByText('Release handoff', { exact: true })).toBeInViewport();
    await expect(preview.getByText('Start from scratch', { exact: true })).toHaveCount(0);
    const examples = preview.getByRole('radiogroup', { name: 'Permission examples' });
    await expect(examples.getByRole('radio', { name: 'Microphone' })).toBeChecked();
    await examples.getByRole('radio', { name: 'Microphone' }).press('ArrowRight');
    await expect(examples.getByRole('radio', { name: 'Accessibility' })).toBeFocused();
    await expect(preview.getByText('Send the preview link to the team.', { exact: true })).toBeInViewport();
    await examples.getByRole('radio', { name: 'Input Monitoring' }).click();
    await expect(preview.getByText('Notes stays in front', { exact: true })).toBeInViewport();
    await expect(preview.getByTestId('practice-keyboard')).toHaveCount(0);
    expect(host.getInvocations('request_permission_setup')).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(preview.getByText('Add reading time to articles', { exact: true })).toBeInViewport();
    const article = preview.getByRole('tab', { name: 'Article.tsx', exact: true });
    const helper = preview.getByRole('tab', { name: 'reading-time.ts', exact: true });
    await expect(article).toHaveAttribute('aria-selected', 'true');
    await article.press('ArrowRight');
    await expect(helper).toBeFocused();
    await expect(preview.getByRole('tabpanel').getByText('const words = text.trim().split(/\\s+/).filter(Boolean);', { exact: false })).toBeInViewport();
    await preview.getByRole('tab', { name: 'Checks', exact: true }).click();
    await expect(preview.getByText('Rounds up partial minutes', { exact: true })).toBeInViewport();
    await expect(preview.getByText('12 pages built', { exact: true })).toBeInViewport();
    await expect(preview.getByText('Build passed', { exact: true })).toBeInViewport({ ratio: 1 });
    expect(host.getInvocations('harness_verify_connection')).toHaveLength(0);
    await expect(dialog.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
  } finally {
    await context.close();
    await host.dispose();
  }
});
