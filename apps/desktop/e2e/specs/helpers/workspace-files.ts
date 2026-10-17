import { expect, type Locator, type Page } from '@playwright/test';
import { openSeededThread } from './workspace-open.js';

export const WORKTREE = '/workspace/.exec-threads/repo-1/wt-main';

/** Opens the seeded thread with the right-hand files panel pressed on. */
export async function openFilesPanel(page: Page): Promise<void> {
  await openSeededThread(page);
  const toggle = page.getByRole('button', { name: 'Toggle files panel' });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) === 'false') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
}

/** Opens a root-level file by clicking its row in the file tree. */
export async function openTreeFile(page: Page, name: string, tabName: RegExp): Promise<void> {
  const row = page.getByRole('button', { name, exact: true });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByRole('tab', { name: tabName })).toBeVisible();
}

/** Types at the end of a Monaco model so existing content is preserved. */
export async function appendInMonaco(page: Page, text: string): Promise<Locator> {
  const editor = page.locator('.monaco-editor').first();
  await expect(editor).toBeVisible();
  await editor.locator('.view-lines').click();
  await page.keyboard.press('ControlOrMeta+End');
  // insertText bypasses Monaco's suggest widget, which swallows fast key events.
  await page.keyboard.insertText(text);
  return editor;
}

/** Expands a file tree folder and asserts it is expanded, whatever its initial state. */
export async function expandTreeFolder(page: Page, name: string): Promise<void> {
  const folder = page.getByRole('button', { name, exact: true });
  await expect(folder).toBeVisible();
  if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
}

/** Presses the editor's save chord, which Monaco derives from the page's user agent, not the host OS. */
export async function pressSave(page: Page): Promise<void> {
  const mac = await page.evaluate(() => /Mac OS X|Macintosh/.test(navigator.userAgent));
  await page.keyboard.press(mac ? 'Meta+s' : 'Control+s');
}
