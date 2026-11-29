import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { openSettings } from './support/account-menu.js';

/** The color a token resolves to on the sidebar, where the app's own surfaces read it. */
const sidebarToken = (page: Page, token: string) => page.locator('aside').first()
  .evaluate((element, name) => getComputedStyle(element).getPropertyValue(name).trim(), token);
const tileBackground = (page: Page, id: string) => page.locator(`[data-palette-preview="${id}"]`)
  .evaluate((element) => getComputedStyle(element).backgroundColor);

test.describe('Settings: color themes', () => {
  test('a light theme recolors the whole window, and every tile keeps its own colors', async ({ page }) => {
    await page.goto('/console.html');
    await openSettings(page);
    const themes = page.getByRole('radiogroup', { name: 'Theme' });
    await expect(themes.getByRole('radio', { name: 'Graphite' })).toHaveAttribute('aria-checked', 'true');
    expect(await sidebarToken(page, '--accent')).toBe('#36363e');

    await themes.getByRole('radio', { name: 'Paper' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    // Astryx re-marks its wrapper as light; Paper's own selection color must still win there.
    expect(await sidebarToken(page, '--accent')).toBe('#dadef8');
    expect(await sidebarToken(page, '--sidebar')).toBe('#ecebe6');
    expect(await tileBackground(page, 'light')).toBe('rgb(250, 248, 244)');
    expect(await tileBackground(page, 'exec-dark')).toBe('rgb(31, 31, 31)');

    await page.reload();
    await openSettings(page);
    await expect(page.getByRole('radio', { name: 'Paper' })).toHaveAttribute('aria-checked', 'true');
    expect(await page.evaluate(() => localStorage.getItem('exec.appearance'))).toBe('light');
  });
});
