import type { Page } from '@playwright/test';
import { expect } from '../fixtures/test.js';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';

export async function openMainWorktree(page: Page): Promise<void> {
  await page.goto('/console.html');
  const projects = page.getByRole('button', { name: /^Projects/i });
  await expect(projects).toBeVisible();
  if ((await projects.getAttribute('aria-expanded')) !== 'true') await projects.click();
  const repository = page.getByRole('button', { name: /^(Expand|Collapse) exec-monorepo$/ });
  await expect(repository).toBeVisible();
  if ((await repository.getAttribute('aria-expanded')) !== 'true') await repository.click();
  await page.getByText('Playwright Integration', { exact: true }).first().click();
  await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toBeVisible();
}

export async function createCanvas(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New canvas', exact: true }).click();
  await expect(page.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible({ timeout: 15_000 });
}

export async function showLayers(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Layers panel' });
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(page.getByRole('region', { name: 'Layers', exact: true })).toBeVisible();
}

export async function drawFrame(page: Page, host: PlaywrightTauriHost, expectedCount = 1): Promise<void> {
  await expect.poll(() => host.getInvocations('studio_viewport_report').length).toBeGreaterThan(0);
  const tool = page.getByRole('button', { name: 'Frame (F)' });
  await tool.click();
  await expect(tool).toHaveAttribute('aria-pressed', 'true');
  const surface = page.getByLabel('Canvas drawing surface', { exact: true });
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + 80, box.y + box.height * 0.65);
  await page.mouse.down();
  await page.mouse.move(box.x + 250, box.y + box.height * 0.8, { steps: 5 });
  await page.mouse.up();
  await showLayers(page);
  await expect(page.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(expectedCount);
}
