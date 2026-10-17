import { expect, type Page } from '@playwright/test';

export const MEMORY_TITLE = 'Bounded IPC Watchdog Rule';

/** Opens Memory and the seeded note's detail screen. */
export async function openSeededMemoryDetail(page: Page): Promise<void> {
  await page.goto('/console.html');
  await page.getByRole('button', { name: /^Memory/i }).click();
  await expect(page.getByRole('tablist', { name: 'Memory views' })).toBeVisible();
  await page.getByText(MEMORY_TITLE).first().click();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
}

export async function startEditing(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(MEMORY_TITLE);
}
