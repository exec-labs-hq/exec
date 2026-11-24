import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { installGenerationImages, seedGenerations } from './support/library-generations.js';
import { installPlayableGenerations } from './support/library-playable.js';
import { openSeededWorkspace } from './support/open-workspace.js';
import { toasts } from '../fixtures/toasts.js';

async function openGenerations(page: Page): Promise<void> {
  await page.goto('/console.html');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('tab', { name: /^Generations/ }).click();
}

async function selectProject(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: /^Project:/ }).click();
  await page.getByRole('option', { name, exact: true }).click();
}

test.describe('Library generated images', () => {
  test('groups Generations by collapsible project without a saved/draft toggle and preserves search', async ({ page, tauriHost }, testInfo) => {
    const records = seedGenerations(tauriHost);
    await installGenerationImages(page, tauriHost, records);
    await openGenerations(page);
    const tabs = page.getByRole('tablist', { name: 'Library views' });
    await expect(tabs.getByRole('tab')).toHaveText(['Overview', /^Files/, 'Generations3', /^Artifacts/, /^Canvases/]);
    await expect(page.getByRole('button', { name: /^Open generation:/ })).toHaveCount(3);
    await expect(page.getByRole('button', { name: /^Preview image:/ })).toHaveCount(3);
    const gallery = page.getByLabel('Generated media', { exact: true });
    await expect(gallery.locator('article')).toHaveCount(3);
    for (const image of await gallery.getByRole('img').all()) {
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(640);
    }
    await page.screenshot({ path: testInfo.outputPath('library-generations.png') });
    const projectName = tauriHost.state.workspace.repositories[0]!.name;
    await selectProject(page, projectName);
    await expect(page.getByRole('button', { name: /^Open generation:/ })).toHaveCount(2);
    await expect(page.getByRole('button', { name: /^Preview image:/ })).toHaveCount(2);
    await expect(page.getByRole('radiogroup', { name: 'Filter by state' })).toHaveCount(0);
    const toggle = page.getByRole('button', { name: `Toggle ${projectName}`, exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const background = await toggle.evaluate(element => getComputedStyle(element).backgroundImage);
    await toggle.hover();
    await expect.poll(() => toggle.evaluate(element => getComputedStyle(element).backgroundImage)).toBe(background);
    await toggle.click();
    await expect(page.getByRole('button', { name: /^Open generation:/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Preview image:/ })).toHaveCount(0);
    await toggle.click();
    await expect(page.getByRole('button', { name: /^Open generation:/ })).toHaveCount(2);
    await expect(page.getByRole('button', { name: /^Preview image:/ })).toHaveCount(2);
    await selectProject(page, 'All projects');
    const search = page.getByRole('searchbox', { name: 'Search Library', exact: true });
    await search.fill('mOuNtAiN');
    await expect(page.getByRole('button', { name: 'Open generation: mountain-poster.png, saved', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Preview image: mountain-poster.png', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Open generation:/ })).toHaveCount(1);
    await expect(page.getByRole('button', { name: /^Preview image:/ })).toHaveCount(1);
    await search.fill('not-a-generated-image');
    await expect(page.getByText('No items match your search', { exact: true }).filter({ visible: true })).toBeVisible();
    await page.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Open generation:/ })).toHaveCount(3);
    await expect(page.getByRole('button', { name: /^Preview image:/ })).toHaveCount(3);
  });

  test('opens a saved output through the native image reader without changing the current chat', async ({ page, tauriHost }) => {
    const records = seedGenerations(tauriHost);
    await installGenerationImages(page, tauriHost, records);
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Generations/ }).click();
    await page.getByRole('button', { name: 'Preview image: coastal-sunrise.png', exact: true }).click();
    const image = page.getByRole('img', { name: 'coastal-sunrise.png', exact: true });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => ({
      complete: element.complete, width: element.naturalWidth, height: element.naturalHeight,
    }))).toEqual({ complete: true, width: 640, height: 360 });
    await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toContainText('Playwright Integration');
    expect(tauriHost.getInvocations('open_document').at(-1)?.args.path).toBe(records[0]!.path);
    expect(tauriHost.getInvocations('read_file')).not.toContainEqual(expect.objectContaining({ args: { path: records[0]!.path } }));
    expect(tauriHost.getInvocations('start_create_worktree')).toHaveLength(0);
  });

  test('opens a draft output in its source canvas without authorizing its private image path', async ({ page, tauriHost }) => {
    const records = seedGenerations(tauriHost);
    await installGenerationImages(page, tauriHost, records);
    const source = await tauriHost.invoke('console', 'studio_project_create', {
      thread_id: 'wt-main', title: 'Coastal study source', draft: true,
    }) as { projectId: string; slug: string };
    const draft = records.find(record => record.draft)!;
    draft.canvasId = source.projectId;
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Generations/ }).click();
    await page.getByRole('button', { name: 'Open generation: coastal-study.png, draft', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Coastal study source', exact: true })).toBeVisible();
    await expect(page.getByLabel('Canvas drawing surface', { exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('open_document').every(call => call.args.generation !== undefined)).toBe(true);
    expect(tauriHost.getInvocations('get_file_metadata')).toHaveLength(0);
    expect(tauriHost.getInvocations('studio_project_open').at(-1)?.args).toMatchObject({
      thread_id: 'wt-main', slug: source.slug, draft: true,
    });
    expect(tauriHost.getInvocations('start_create_worktree')).toHaveLength(0);
  });

  test('shows an empty generations tab and recovers a listing failure', async ({ page, tauriHost }) => {
    tauriHost.failNext('library_list_generations', { code: 'unavailable', message: 'Images unavailable.' });
    await openGenerations(page);
    await expect(toasts(page).getByRole('alert')).toContainText('Generations could not be loaded');
    await toasts(page).getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page.getByText('No generations found', { exact: true })).toBeVisible();
    await expect(toasts(page).getByRole('alert')).toHaveCount(0);
    expect(tauriHost.getInvocations('library_list_generations').length).toBeGreaterThan(1);
  });

  test('renders playable video and audio cards instead of file rows', async ({ page, tauriHost }, testInfo) => {
    await installPlayableGenerations(page, tauriHost);
    await openGenerations(page);
    const gallery = page.getByLabel('Generated media', { exact: true });
    const video = gallery.locator('video[aria-label="ocean.mp4"]');
    const audio = gallery.locator('audio[aria-label="ocean.wav"]');
    await expect(video).toBeVisible(); await expect(audio).toBeVisible();
    for (const control of [video, audio]) {
      await expect.poll(() => control.evaluate((element: HTMLMediaElement) => element.readyState)).toBeGreaterThanOrEqual(1);
      await control.evaluate((element: HTMLMediaElement) => element.play());
      await expect.poll(() => control.evaluate((element: HTMLMediaElement) => element.currentTime)).toBeGreaterThan(0);
    }
    await page.screenshot({ path: testInfo.outputPath('library-playable-generations.png') });
    expect(tauriHost.getInvocations('read_file').some(call => /\.(mp4|wav)$/.test(String(call.args.path)))).toBe(false);
  });
});
