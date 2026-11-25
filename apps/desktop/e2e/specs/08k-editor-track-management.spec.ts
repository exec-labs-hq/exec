import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { openMainWorktree } from './studio-helpers.js';

async function openVideo(page: Page) {
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  await expect(editor.getByTestId('timeline-dock')).toBeVisible();
  return editor;
}

test('creates and deletes an empty track, protects a locked track, and undoes deletion', async ({ page, tauriHost }) => {
  const editor = await openVideo(page);
  const empty = editor.getByTestId('empty-timeline-actions');
  await expect(empty).toBeVisible();

  await editor.getByRole('button', { name: 'Add to cut' }).press('Enter');
  await page.getByRole('menuitem', { name: 'Track', exact: true }).press('Enter');
  const kinds = page.getByRole('menu', { name: 'Add track', exact: true });
  await expect(kinds.getByRole('menuitem', { name: 'Back to Add', exact: true })).toBeFocused();
  for (const kind of ['Video', 'Overlay', 'Motion', 'Music', 'Voice', 'Sound effects', 'Captions']) {
    await expect(kinds.getByRole('menuitem', { name: kind, exact: true })).toBeEnabled();
  }
  await kinds.getByRole('menuitem', { name: 'Music', exact: true }).press('Enter');
  const track = editor.getByRole('row', { name: 'Music', exact: true });
  await expect(track).toBeVisible();
  expect(tauriHost.getInvocations('studio_timeline_edit').at(-1)?.args.ops).toEqual([{ op: 'track_add', kind: 'music', name: 'Music' }]);

  const trigger = track.getByRole('button', { name: /^Music track/ });
  const menu = page.getByRole('menu', { name: 'Music track', exact: true });
  const remove = menu.getByRole('menuitem', { name: 'Delete track', exact: true });
  await track.getByRole('button', { name: 'Lock Music', exact: true }).click();
  await expect(trigger).toHaveAccessibleName('Music track (locked)');
  await trigger.press('Enter');
  await expect(remove).toBeDisabled();
  await expect(menu.getByText('Unlock the track first.')).toBeVisible();
  await menu.getByRole('menuitemcheckbox', { name: 'Unlock Music', exact: true }).click();
  await expect(remove).toBeEnabled();
  await page.keyboard.press('Escape');

  const tools = editor.getByRole('toolbar', { name: 'Edit tools', exact: true });
  await tools.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(track).toHaveCount(0);
  await expect(empty).toBeVisible();
  await editor.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(track).toBeVisible();
  await trigger.press('Enter');
  await remove.press('Enter');
  await expect(track).toHaveCount(0);
  await expect(empty).toBeVisible();
  await editor.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(track).toBeVisible();
  await trigger.press('Enter');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Delete');
  await expect(track).toHaveCount(0);
});

test('explains why a track with a clip cannot be deleted', async ({ page, tauriHost }) => {
  const editor = await openVideo(page);
  await editor.getByRole('button', { name: 'Add to cut' }).click();
  await page.getByRole('menuitem', { name: 'Scene', exact: true }).click();
  const track = editor.locator('[data-track-kind="motion"]');
  await expect(track.getByRole('button', { name: /^Editable Scene,/ })).toBeVisible();
  await track.getByRole('button', { name: / track$/ }).first().click();
  const remove = page.getByRole('menuitem', { name: 'Delete track', exact: true });
  await expect(remove).toBeDisabled();
  await expect(page.getByText('Move or remove its clips first.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor.getByRole('toolbar', { name: 'Edit tools' }).getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
  expect(tauriHost.getInvocations('studio_timeline_edit')).toHaveLength(1);
});

test('opens the shared track picker from a centered New track button', async ({ page, tauriHost }, info) => {
  const editor = await openVideo(page);
  await editor.getByRole('button', { name: 'Add to cut' }).click();
  await page.getByRole('menuitem', { name: 'Scene', exact: true }).click();
  const lane = editor.locator('[data-new-track-lane]');
  const button = lane.getByRole('button', { name: 'New track', exact: true });
  await expect(button).toBeVisible();
  const centered = await button.evaluate((button) => {
    const card = button.parentElement!.parentElement!.getBoundingClientRect();
    const bounds = button.getBoundingClientRect();
    return Math.abs(bounds.x + bounds.width / 2 - card.x - card.width / 2) < 1
      && Math.abs(bounds.y + bounds.height / 2 - card.y - card.height / 2) < 1;
  });
  expect(centered).toBe(true);
  await lane.locator(':scope > div').first().screenshot({ path: info.outputPath('new-track-button.png') });

  await button.press('Space');
  const picker = page.getByRole('menu', { name: 'Add track', exact: true });
  await expect(picker.getByRole('menuitem', { name: 'Video', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  await button.click();
  await picker.getByRole('menuitem', { name: 'Voice', exact: true }).click();
  await expect(editor.getByRole('row', { name: 'Voice', exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('studio_timeline_edit').at(-1)?.args.ops).toEqual([{ op: 'track_add', kind: 'voice', name: 'Voice' }]);
});

test('uses compact type for frame-rate confirmation and restores focus on cancel', async ({ page }, info) => {
  const editor = await openVideo(page);
  await editor.getByRole('button', { name: 'Timeline options', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Inspector', exact: true }).click();
  const panel = editor.getByRole('complementary', { name: 'Timeline inspector' });
  const fps = panel.getByRole('radiogroup', { name: 'Frame rate' });
  await fps.getByRole('radio', { name: '60', exact: true }).click();
  const confirmation = panel.getByRole('region', { name: 'Confirm frame rate change' });
  await expect(confirmation.getByText('Clip timing may be rounded.')).toHaveCSS('font-size', '11.5px');
  await expect(confirmation.getByText('Use 60 fps')).toHaveCSS('font-size', '12px');
  await confirmation.screenshot({ path: info.outputPath('frame-rate-dark.png') });
  await page.locator('html').evaluate((root) => { root.dataset.theme = 'light'; });
  await confirmation.screenshot({ path: info.outputPath('frame-rate-light.png') });
  await confirmation.getByRole('button', { name: 'Cancel frame rate change' }).press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(fps.getByRole('radio', { name: '30', exact: true })).toBeFocused();
});
