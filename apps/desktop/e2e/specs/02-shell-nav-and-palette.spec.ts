import { expect, test } from '../fixtures/test.js';
import { dragHorizontally, openMainWorktree } from './support/workspace-actions.js';

test.describe('Shell Chrome, Sidebar Resize, Route History, Theme & Command Palette', () => {
  test('toggles sidebar open/closed and clamps sidebar resize handle within [220px, 420px]', async ({
    page,
  }) => {
    await page.goto('/console.html');

    const collapseBtn = page.getByRole('button', { name: 'Collapse sidebar' });
    await expect(collapseBtn).toBeVisible();

    const resizeHandle = page.getByRole('separator', { name: 'Resize sidebar' });
    await expect(resizeHandle).toBeVisible();
    const initialVal = Number(await resizeHandle.getAttribute('aria-valuenow'));
    const physicalWidth = () => resizeHandle.evaluate((node) => node.closest('aside')!.getBoundingClientRect().width);
    await dragHorizontally(page, resizeHandle, 80);
    await expect.poll(async () => Number(await resizeHandle.getAttribute('aria-valuenow')) - initialVal).toBeGreaterThan(50);
    await expect.poll(physicalWidth).toBeGreaterThan(initialVal + 50);

    // Both production pointer and keyboard handlers own the [220, 420] contract.
    await dragHorizontally(page, resizeHandle, -1000);
    await expect(resizeHandle).toHaveAttribute('aria-valuenow', '220');
    await expect.poll(physicalWidth).toBe(220);
    await resizeHandle.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(resizeHandle).toHaveAttribute('aria-valuenow', '220');

    await dragHorizontally(page, resizeHandle, 1000);
    await expect(resizeHandle).toHaveAttribute('aria-valuenow', '420');
    await expect.poll(physicalWidth).toBe(420);
    await resizeHandle.focus();
    await page.keyboard.press('ArrowRight');
    await expect(resizeHandle).toHaveAttribute('aria-valuenow', '420');

    await collapseBtn.click();
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();

    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect.poll(physicalWidth).toBe(420);
  });

  test('collapsed sidebar is an icon-only rail whose Projects entry reopens the full sidebar', async ({ page }) => {
    await page.goto('/console.html');
    const home = page.getByRole('button', { name: 'Home', exact: true });
    const rail = page.locator('aside').filter({ has: home });
    const railWidth = () => rail.evaluate((node) => node.getBoundingClientRect().width);

    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
    // A narrow rail stays visible instead of the sidebar disappearing.
    await expect.poll(railWidth).toBe(52);
    await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toHaveCount(0);
    for (const name of ['Home', 'Search', 'Memory', 'Plans', 'Loops', 'Projects', 'New bot', 'Settings']) {
      await expect(rail.getByRole('button', { name, exact: true })).toBeVisible();
    }
    // Earlier tasks only appears while legacy task rows exist; every seeded row is a bot now.
    await expect(rail.getByRole('button', { name: 'Earlier tasks', exact: true })).toHaveCount(0);

    await home.hover();
    await expect(page.getByRole('tooltip').filter({ hasText: 'Home' })).toBeVisible();

    await rail.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Projects/i })).toHaveAttribute('aria-expanded', 'true');
  });

  test('the sidebar and the files panel share the same default width', async ({ page }) => {
    await openMainWorktree(page);
    const toggle = page.getByRole('button', { name: 'Toggle files panel' });
    if ((await toggle.getAttribute('aria-pressed')) === 'false') await toggle.click();
    const asideWidth = (name: string) => page.getByRole('separator', { name })
      .evaluate((node) => node.closest('aside')!.getBoundingClientRect().width);
    await expect.poll(() => asideWidth('Resize sidebar')).toBe(260);
    await expect.poll(() => asideWidth('Resize files panel')).toBe(260);
  });

  test('navigates across routes and traverses Back and Forward history stack', async ({
    page,
  }) => {
    await page.goto('/console.html');

    const backBtn = page.getByRole('button', { name: 'Back', exact: true });
    const forwardBtn = page.getByRole('button', { name: 'Forward', exact: true });
    await expect(backBtn).toBeDisabled();
    await expect(forwardBtn).toBeDisabled();

    await page.getByRole('button', { name: /^Plans/i }).click();
    await expect(page.getByText('Playwright Browser UI Integration')).toBeVisible();
    await expect(backBtn).toBeEnabled();

    await page.getByRole('button', { name: /^Loops/i }).click();
    await expect(page.getByRole('heading', { name: 'Loops' })).toBeVisible();

    await backBtn.click();
    await expect(page.getByText('Playwright Browser UI Integration')).toBeVisible();
    await expect(forwardBtn).toBeEnabled();

    await forwardBtn.click();
    await expect(page.getByRole('heading', { name: 'Loops' })).toBeVisible();
  });

  test('switches Light and Dark theme and persists appearance across reload', async ({
    page,
  }) => {
    await page.goto('/console.html');

    const switchLight = page.getByRole('button', { name: 'Switch to light theme' });
    await expect(switchLight).toBeVisible();
    await switchLight.click();

    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();
    const storedMode = await page.evaluate(() => localStorage.getItem('exec.appearance'));
    expect(storedMode).toBe('light');

    await page.reload();
    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();

    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
  });

  test('opens Search command palette, filters items, and jumps to selected target', async ({
    page,
  }) => {
    await page.goto('/console.html');

    const searchTrigger = page.getByRole('button', { name: 'Search', exact: true });
    await searchTrigger.focus();
    await page.keyboard.press('Enter');
    const searchInput = page.getByPlaceholder('Search bots, worktrees, projects, and pages');
    await expect(searchInput).toBeVisible();
    const palette = page.getByRole('dialog', { name: 'Search', exact: true });
    await expect(searchInput).toBeFocused();
    for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      await expect.poll(() => palette.evaluate((node) => node.contains(document.activeElement))).toBe(true);
      await expect(searchInput).toBeFocused();
    }
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeFocused();
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(searchInput).toBeFocused();

    await searchInput.fill('Playwright Integration');
    const option = page.getByRole('option', { name: /Playwright Integration/i }).first();
    await expect(option).toBeVisible();
    await searchInput.press('ArrowDown');
    await expect(searchInput).toBeFocused();
    await searchInput.press('Enter');

    await expect(page.getByRole('tablist', { name: 'Open chats and files' })).toBeVisible();
  });

  test('handles window:close-requested with QuitConfirmation cancel and confirm', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    await tauriHost.emit('window:close-requested', {});
    await expect(page.getByRole('heading', { name: 'Quit Exec?' })).toBeVisible();

    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { name: 'Quit Exec?' })).toBeHidden();
    expect(tauriHost.getInvocations('cancel_console_close').length).toBeGreaterThan(0);

    await tauriHost.emit('window:close-requested', {});
    await expect(page.getByRole('heading', { name: 'Quit Exec?' })).toBeVisible();
    await page.getByRole('button', { name: 'Quit Exec', exact: true }).click();
    expect(tauriHost.getInvocations('quit_exec').length).toBe(1);
  });
});
