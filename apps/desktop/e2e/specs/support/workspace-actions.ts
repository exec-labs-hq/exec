import { expect, type Locator, type Page } from '@playwright/test';

export async function revealSeededRepository(page: Page): Promise<Locator> {
  const projects = page.getByRole('button', { name: /^Projects/i });
  await expect(projects).toBeVisible();
  if (await projects.getAttribute('aria-expanded') !== 'true') await projects.click();
  await expect(projects).toHaveAttribute('aria-expanded', 'true');
  const repository = page.getByRole('button', { name: /^(Expand|Collapse) exec-monorepo$/ });
  await expect(repository).toBeVisible();
  return repository;
}

export async function openMainWorktree(page: Page, navigate = true): Promise<void> {
  if (navigate) await page.goto('/console.html');
  const repository = await revealSeededRepository(page);
  if (await repository.getAttribute('aria-expanded') !== 'true') await repository.click();
  await expect(repository).toHaveAttribute('aria-expanded', 'true');
  await page.getByText('Playwright Integration', { exact: true }).first().click();
  await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Playwright Integration, chat', exact: true })).toBeVisible();
}

export async function openProjectDeletion(page: Page): Promise<Locator> {
  await page.goto('/console.html');
  await (await revealSeededRepository(page)).hover();
  await page.getByRole('button', { name: 'Delete exec-monorepo', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Nightly Audit', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Delete project', exact: true })).toBeEnabled();
  return dialog;
}

export async function dragHorizontally(page: Page, separator: Locator, delta: number): Promise<void> {
  await expect(separator).toBeVisible();
  const box = await separator.boundingBox();
  expect(box, 'Visible resize control must have physical bounds').not.toBeNull();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta, y, { steps: 12 });
  await page.mouse.up();
}

export async function visibleWidth(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box, 'Visible region must have physical bounds').not.toBeNull();
  return box!.width;
}
