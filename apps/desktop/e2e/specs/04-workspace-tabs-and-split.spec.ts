import { expect, test } from '../fixtures/test.js';
import { dragHorizontally, openMainWorktree, visibleWidth } from './support/workspace-actions.js';

test.describe('Workspace Tab Strip, Roving Keyboard Focus, Context Menu, Split Viewports & Persistence', () => {
  test('opens worktree tab strip, creates new Markdown and Browser tabs from + menu, and navigates via roving keyboard focus', async ({
    page,
  }) => {
    await openMainWorktree(page);

    const newTabBtn = page.getByRole('button', { name: 'New workspace tab' }).first();
    await expect(newTabBtn).toBeVisible();
    await newTabBtn.click();

    await page.getByRole('menuitem', { name: 'New markdown' }).click();
    await expect(page.getByRole('tab', { name: /untitled\.md, markdown document/i })).toBeVisible();

    await newTabBtn.click();
    await page.getByRole('menuitem', { name: 'New browser' }).click();
    await expect(page.getByRole('textbox', { name: 'Address' })).toBeVisible();

    const chatTab = page.getByRole('tab', { name: /Playwright Integration, chat/i });
    await chatTab.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: /Verify auth module, chat/i })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('renames a tab inline via context menu Change Title and persists to host', async ({
    page,
    tauriHost,
  }) => {
    await openMainWorktree(page);

    const chatTab = page.getByRole('tab', { name: /Playwright Integration, chat/i });
    await expect(chatTab).toBeVisible();
    await chatTab.click({ button: 'right' });

    await page.getByRole('menuitem', { name: 'Change Title' }).click();
    const titleInput = page.getByRole('textbox', { name: /Change title for Playwright Integration/i });
    await expect(titleInput).toBeVisible();
    await titleInput.fill('Auth & Canvas Verification');
    await titleInput.press('Enter');

    await expect(page.getByRole('tab', { name: /Auth & Canvas Verification, chat/i })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('harness_conversation_rename').length).toBe(1);
    expect(tauriHost.getInvocations('harness_conversation_rename')[0]?.args).toMatchObject({
      title: 'Auth & Canvas Verification',
    });
  });

  test('pins and unpins a tab via context menu and persists tab state across reload', async ({
    page,
  }) => {
    await openMainWorktree(page);

    const chatTab = page.getByRole('tab', { name: /Playwright Integration, chat/i });
    await chatTab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Pin Tab' }).click();
    await expect(chatTab.getByLabel('Pinned tab')).toBeVisible();

    await page.reload();
    await openMainWorktree(page, false);
    await expect(page.getByRole('tab', { name: /Playwright Integration, chat/i }).getByLabel('Pinned tab')).toBeVisible();

    await page.getByRole('tab', { name: /Playwright Integration, chat/i }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Unpin Tab' }).click();
    await expect(page.getByRole('tab', { name: /Playwright Integration, chat/i }).getByLabel('Pinned tab')).toBeHidden();
  });

  test('moves a tab to Split Right and retains resized geometry across tab and sidebar changes', async ({
    page,
  }) => {
    await openMainWorktree(page);

    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'New markdown' }).click();

    const mdTab = page.getByRole('tab', { name: /Untitled.*markdown document/i });
    await expect(mdTab).toBeVisible();
    await mdTab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move Tab to Split Right' }).click();

    const tablists = page.getByRole('tablist', { name: 'Open chats and files' });
    await expect(tablists).toHaveCount(2);

    const splitHandle = page.getByRole('separator', { name: 'Resize workspace split', exact: true });
    await expect(splitHandle).toBeVisible();
    const main = page.getByRole('region', { name: 'Main workspace split', exact: true });
    const right = page.getByRole('region', { name: 'Right workspace split', exact: true });
    const initialMain = await visibleWidth(main);
    const initialRight = await visibleWidth(right);
    await dragHorizontally(page, splitHandle, 120);
    await expect.poll(() => visibleWidth(main)).toBeGreaterThan(initialMain + 80);
    await expect.poll(() => visibleWidth(right)).toBeLessThan(initialRight - 80);
    const resizedMain = await visibleWidth(main);
    await main.getByRole('tab', { name: 'Verify auth module, chat', exact: true }).click();
    await expect.poll(async () => Math.abs(await visibleWidth(main) - resizedMain)).toBeLessThan(1);
    // Opening a split collapses both rails, so the sidebar starts closed.
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await expect.poll(() => visibleWidth(main)).toBeLessThan(resizedMain - 40);
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
    await expect.poll(async () => Math.abs(await visibleWidth(main) - resizedMain)).toBeLessThan(1);
    await expect(tablists).toHaveCount(2);
    await expect(mdTab).toBeVisible();
  });

  test('opening a split collapses both rails and keeps them exclusive afterwards', async ({ page }) => {
    await openMainWorktree(page);
    const toggle = page.getByRole('button', { name: 'Toggle files panel' });
    if ((await toggle.getAttribute('aria-pressed')) === 'false') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Collapse sidebar', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'New markdown' }).click();
    await page.getByRole('tab', { name: /Untitled.*markdown document/i }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move Tab to Split Right' }).click();
    await expect(page.getByRole('tablist', { name: 'Open chats and files' })).toHaveCount(2);

    // Both rails give the split their room, whichever side it opened on.
    await expect(page.getByRole('button', { name: 'Expand sidebar', exact: true })).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    // A rail reopened during the split is not collapsed again, and it displaces the other rail.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Collapse sidebar', exact: true })).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  test('closing a focused chat selects and focuses its adjacent tab', async ({ page }) => {
    await openMainWorktree(page);
    const closing = page.getByRole('tab', { name: 'Verify auth module, chat', exact: true });
    const adjacent = page.getByRole('tab', { name: 'Playwright Integration, chat', exact: true });
    await closing.click();
    await closing.focus();
    await expect(closing).toBeFocused();
    await page.getByRole('button', { name: 'Close Verify auth module', exact: true }).click();
    await expect(closing).toHaveCount(0);
    await expect(adjacent).toHaveAttribute('aria-selected', 'true');
    await expect(adjacent).toBeFocused();
  });
});
