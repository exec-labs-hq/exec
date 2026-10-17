import { expect, type Page } from '@playwright/test';

const REPOSITORY_NAME = 'exec-monorepo';

/**
 * Expands Projects and the seeded repository, then opens a workspace thread.
 * Every step asserts the resulting aria state so a missing control fails loudly.
 */
export async function openSeededWorkspace(page: Page, threadTitle: string): Promise<void> {
  const projects = page.getByRole('button', { name: /^Projects/i });
  await expect(projects).toBeVisible();
  if ((await projects.getAttribute('aria-expanded')) === 'false') await projects.click();
  await expect(projects).toHaveAttribute('aria-expanded', 'true');

  const repository = page.getByRole('button', { name: new RegExp(`^(Expand|Collapse) ${REPOSITORY_NAME}$`) });
  await expect(repository).toBeVisible();
  if ((await repository.getAttribute('aria-expanded')) === 'false') await repository.click();
  await expect(repository).toHaveAttribute('aria-expanded', 'true');

  await page.getByText(threadTitle).first().click();
}

/** Shows the right-hand Changes panel for the open workspace. */
export async function openChangesPanel(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Toggle files panel' });
  if ((await toggle.getAttribute('aria-pressed')) === 'false') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Changes', exact: true }).click();
}
