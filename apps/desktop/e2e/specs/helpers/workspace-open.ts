import { expect, type Page } from '@playwright/test';

const REPOSITORY = 'exec-monorepo';

/** Expands a sidebar disclosure and asserts the resulting aria state. */
async function expand(page: Page, name: RegExp): Promise<void> {
  const toggle = page.getByRole('button', { name });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/** Opens the console, expands Projects and the seeded repository, and selects a thread. */
export async function openSeededThread(page: Page, threadTitle = 'Playwright Integration'): Promise<void> {
  await page.goto('/console.html');
  await expand(page, /^Projects/i);
  await expand(page, new RegExp(`^(Expand|Collapse) ${REPOSITORY}$`));
  await page.getByText(threadTitle, { exact: true }).first().click();
  await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toBeVisible();
}

/** Opens the seeded chat and waits for its persisted assistant turn to render. */
export async function openSeededChat(page: Page): Promise<void> {
  await openSeededThread(page);
  await expect(page.getByText('I verified the session epoch transitions and Studio host sync.')).toBeVisible();
}

/** Opens the "+" menu on the first tab strip and picks an item. */
export async function newWorkspaceTab(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: item }).click();
}
