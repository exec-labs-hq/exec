import { seedEditorCut } from '../fixtures/editor-timeline.js';
import { expect, test } from '../fixtures/test.js';
import { openMainWorktree } from './studio-helpers.js';

test('opens an empty Editor with media, audio and motion blocks and no Templates page', async ({ page, tauriHost }, testInfo) => {
  tauriHost.overrideCommand('studio_generated_audio_list', async () => ({
    items: ['music', 'voice', 'sfx'].map((kind, index) => ({
      id: `1795350000000-${String(index).repeat(32)}`,
      kind, durationMs: [12_000, 8_400, 1_800][index], createdAt: 1795350000000,
    })),
    nextCursor: null,
  }));
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  await expect(editor.getByRole('button', { name: 'Media', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const media = editor.getByTestId('timeline-assets-tray');
  await expect(media).toBeVisible();
  await expect(media.getByRole('radio', { name: 'This video' })).toBeChecked();
  await expect(media.getByText('No media in this video')).toBeVisible();
  const emptyTimeline = editor.getByTestId('empty-timeline-actions');
  await expect(emptyTimeline.getByRole('button', { name: 'Add media', exact: true })).toBeVisible();
  await expect(emptyTimeline.getByRole('button', { name: 'Generate music', exact: true })).toBeVisible();
  await expect(emptyTimeline.getByRole('button', { name: 'Generate voice', exact: true })).toBeVisible();
  await expect(editor.getByRole('button', { name: /templates/i })).toHaveCount(0);
  await media.screenshot({ path: testInfo.outputPath('editor-media.png') });

  await media.getByRole('radio', { name: 'Generated', exact: true }).click();
  await expect(media.getByRole('region', { name: 'Generated audio' }).getByRole('listitem')).toHaveCount(3);
  await media.screenshot({ path: testInfo.outputPath('editor-generated.png') });

  await editor.getByRole('button', { name: 'Motion', exact: true }).click();
  const motion = editor.getByTestId('timeline-block-gallery');
  await expect(motion).toBeVisible();
  await expect(editor.getByRole('button', { name: /templates/i })).toHaveCount(0);
  const category = motion.getByRole('combobox', { name: 'Motion block category' });
  const search = motion.getByRole('searchbox', { name: 'Search motion blocks' });
  const kinetic = motion.getByRole('button', { name: 'Add Kinetic Title at playhead' });
  await expect.poll(() => kinetic.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await motion.screenshot({ path: testInfo.outputPath('editor-motion-blocks.png') });

  await category.selectOption('data');
  await expect(kinetic).toBeHidden();
  await search.fill('unknown motion block');
  await expect(motion.getByText('No matching blocks')).toBeVisible();
  await motion.getByRole('button', { name: 'Clear filters' }).click();
  await expect(category).toHaveValue('all');
  await expect(kinetic).toBeVisible();
  await category.selectOption('data');
  await search.fill('count');
  await motion.getByRole('button', { name: 'Add Stat Count-Up at playhead' }).click();
  await expect(motion).toBeHidden();
  await expect(editor.getByRole('button', { name: /^Stat Count-Up,/ })).toBeVisible();
});

test('previews generated audio and pauses and resumes at the same position', async ({ page, tauriHost }) => {
  const id = '1795350000000-' + '1'.repeat(32);
  tauriHost.overrideCommand('studio_generated_audio_list', async () => ({
    items: [{ id, kind: 'voice', durationMs: 5_000, createdAt: 1795350000000 }],
    nextCursor: null,
  }));

  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();

  // Playwright's browser has no native Exec scheme. Substitute a five-second PCM fixture
  // for this one reference while exercising WebKit's actual decoder and playback clock.
  await page.evaluate((assetId) => {
    const sampleRate = 8_000;
    const length = sampleRate * 5 * 2;
    const bytes = new Uint8Array(44 + length);
    const header = new DataView(bytes.buffer);
    for (const [offset, value] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']] as const) {
      bytes.set(new TextEncoder().encode(value), offset);
    }
    header.setUint32(4, 36 + length, true);
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, sampleRate, true);
    header.setUint32(28, sampleRate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    header.setUint32(40, length, true);
    const fixture = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')!;
    Object.defineProperty(HTMLMediaElement.prototype, 'src', {
      ...src,
      set(this: HTMLMediaElement, value: string) {
        const useFixture = value.startsWith('exec-studio://') && value.endsWith(`/generated-audio/${assetId}`);
        src.set?.call(this, useFixture ? fixture : value);
      },
    });
  }, id);

  const media = page.getByTestId('timeline-assets-tray');
  await media.getByRole('radio', { name: 'Generated', exact: true }).click();
  await media.getByRole('button', { name: 'Play Voiceover', exact: true }).press('Enter');
  const ring = media.getByRole('progressbar', { name: 'Voiceover preview progress' });
  const elapsed = async () => Number(await ring.getAttribute('aria-valuenow'));
  await expect.poll(elapsed).toBeGreaterThan(0.1);
  await expect(ring).toHaveAttribute('aria-valuemax', '5');
  await media.getByRole('button', { name: 'Pause Voiceover', exact: true }).click();
  const resume = media.getByRole('button', { name: 'Resume Voiceover', exact: true });
  await expect(resume).toBeVisible();
  const pausedAt = await elapsed();
  expect(pausedAt).toBeGreaterThan(0.1);
  await resume.click();
  await expect.poll(elapsed).toBeGreaterThan(pausedAt + 0.1);
  await media.getByRole('radio', { name: 'This video', exact: true }).click();
  await expect(ring).toHaveCount(0);
  expect(tauriHost.getInvocations('studio_generated_audio_import')).toHaveLength(0);
});

test('sets export options with the keyboard at the minimum window size', async ({ page, tauriHost }, testInfo) => {
  const jobId = 'export-library-ui';
  tauriHost.overrideCommand('studio_export_start', async () => ({ jobId }));
  await page.setViewportSize({ width: 1040, height: 680 });
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  await seedEditorCut(editor, tauriHost, 'agent-relay');
  const trigger = editor.getByRole('button', { name: 'Export video', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Export video' });

  await trigger.press('Enter');
  await expect(dialog).toBeFocused();
  const submit = dialog.getByTestId('export-submit');
  await expect(submit).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByTestId('export-choose-folder')).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByTestId('export-estimate-line')).toContainText('About 12 s.');
  await dialog.screenshot({ path: testInfo.outputPath('editor-export.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.press('Enter');
  const standard = dialog.getByRole('radio', { name: 'Standard' });
  const draft = dialog.getByRole('radio', { name: 'Draft - 720p' });
  const size1080 = dialog.getByRole('radio', { name: '1080p' });
  await dialog.getByText('1080p', { exact: true }).click();
  await expect(size1080).toBeChecked();
  await standard.press('ArrowRight');
  await expect(draft).toBeChecked();
  await expect(size1080).toBeDisabled();
  await draft.press('ArrowLeft');
  await expect(size1080).toBeEnabled();
  await expect(size1080).toBeChecked();
  await dialog.getByRole('textbox', { name: 'Export file name' }).fill('Relay preview');
  await submit.click();
  await expect.poll(() => tauriHost.getInvocations('studio_export_start').at(-1)?.args).toMatchObject({
    name: 'Relay preview', quality: 'standard', size: '1080p',
  });
  await expect(dialog.getByTestId('export-progress')).toBeVisible();
  const { project_id: projectId } = tauriHost.getInvocations('studio_export_start').at(-1)!.args;
  await tauriHost.emit('studio://export', {
    jobId, projectId: String(projectId), state: 'done', pct: 100,
    output: {
      projectId: String(projectId), handle: 'a'.repeat(64), fileName: 'relay-preview.mp4',
      bytes: 5_000_000, durationMs: 16_000, planHash: '0'.repeat(64),
    },
  });
  await expect(dialog.getByText('Export ready')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close export', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});
