import type { Page } from '@playwright/test';
import { expect } from '../fixtures/test.js';
import { openSettings } from './support/account-menu.js';

export async function openRecoveryChat(page: Page): Promise<void> {
  await page.goto('/console.html');
  const projects = page.getByRole('button', { name: /^Projects/i });
  await expect(projects).toBeVisible();
  if (await projects.getAttribute('aria-expanded') !== 'true') await projects.click();
  await expect(projects).toHaveAttribute('aria-expanded', 'true');
  const repository = page.getByRole('button', { name: /^(Expand|Collapse) exec-monorepo$/ });
  await expect(repository).toBeVisible();
  if (await repository.getAttribute('aria-expanded') !== 'true') await repository.click();
  await expect(repository).toHaveAttribute('aria-expanded', 'true');
  await page.getByText('Playwright Integration', { exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Coding conversation' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Task for coding agent' })).toBeVisible();
}

export async function openRecoverySettings(page: Page, tab = 'General') {
  await openSettings(page);
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  await expect(settings).toBeVisible();
  await page.getByRole('tab', { name: tab, exact: true }).click();
  await expect(settings.getByRole('heading', { name: tab, exact: true })).toBeVisible();
  return settings;
}
