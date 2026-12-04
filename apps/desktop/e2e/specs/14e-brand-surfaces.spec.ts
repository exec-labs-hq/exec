import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { openSettings } from './support/account-menu.js';
import { openMainWorktree } from './support/workspace-actions.js';

const gradient = /linear-gradient\(/;
const visibleStage = (page: Page) => page.locator('.surface-stage:visible');

async function openHome(page: Page) {
  await page.goto('/console.html');
  await expect(page.getByRole('button', { name: /^Start from scratch/ })).toBeVisible();
}

async function startDraftChat(page: Page) {
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'Agents', exact: true }).press('ArrowRight');
  await page.getByRole('menu', { name: 'Agents', exact: true }).getByRole('menuitem', { name: 'Codex', exact: true }).click();
}

test('the gradient is reserved for starting surfaces', async ({ page }) => {
  await openHome(page);
  const stage = visibleStage(page);
  await expect(stage).toHaveCSS('background-image', gradient);
  await expect(page.locator('.win-nav')).toHaveCSS('background-image', 'none');
  await expect(page.locator('aside.sidebar')).toHaveCSS('background-image', 'none');
  await expect(page.getByRole('button', { name: /^Start from scratch/ })).toHaveCSS('background-image', 'none');

  await openMainWorktree(page, false);
  await expect(stage).toHaveCount(0);

  await startDraftChat(page);
  await expect(page.getByRole('heading', { name: 'Ready when you are' })).toBeVisible();
  await expect(stage).toHaveCSS('background-image', gradient);
});

test('the entry surface follows theme changes and keeps True Black flat', async ({ page }) => {
  await openHome(page);
  const stage = visibleStage(page);
  const graphiteGradient = await stage.evaluate((element) => getComputedStyle(element).backgroundImage);

  await openSettings(page);
  const settings = page.getByRole('region', { name: 'Settings' });
  await expect(settings).toHaveCSS('background-image', 'none');
  await settings.getByRole('radio', { name: 'Paper', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'paper');
  await page.keyboard.press('Escape');
  await expect(stage).toHaveCSS('background-image', gradient);
  expect(await stage.evaluate((element) => getComputedStyle(element).backgroundImage)).not.toBe(graphiteGradient);

  await openSettings(page);
  await settings.getByRole('radio', { name: 'True Black', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'true-black');
  await page.keyboard.press('Escape');
  await expect(stage).toHaveCSS('background-image', 'none');
});

test('forced colors suppresses the decorative gradients', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium supports forced-colors emulation');
  await openHome(page);
  const stage = visibleStage(page);
  await expect(stage).toHaveCSS('background-image', gradient);

  // Suppress automatic gradient removal so this checks Exec's own rule.
  await page.addStyleTag({ content: '.surface-stage { forced-color-adjust: none; }' });
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(stage).toHaveCSS('background-image', 'none');
});
