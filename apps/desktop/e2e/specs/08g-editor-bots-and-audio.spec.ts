import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { openMainWorktree } from './studio-helpers.js';

async function createBotVideo(page: Page, title: string): Promise<void> {
  await page.goto('/console.html');
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Create bot', exact: true });
  await setup.getByLabel('Name', { exact: true }).fill(title);
  await setup.getByRole('button', { name: 'Create bot', exact: true }).click();
  await expect(setup).toBeHidden();
  const add = page.getByRole('button', { name: 'New resource', exact: true });
  if (!await add.isVisible()) await page.getByRole('button', { name: 'Toggle bot sidebar', exact: true }).click();
  await add.click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
}

test('a personal Bot can create and reopen a video in its own Editor', async ({ page, tauriHost }) => {
  await createBotVideo(page, 'Motion Bot');

  const editor = page.getByTestId('editor-view');
  const names = page.getByRole('tablist', { name: 'Open resources' });
  await expect(editor.getByRole('button', { name: 'Open draft', exact: true })).toBeVisible();
  await expect(editor.getByRole('button', { name: /templates/i })).toHaveCount(0);
  await expect(names.getByRole('tab', { name: 'Video: Untitled video, unsaved changes', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Detach Untitled video', exact: true })).toHaveCount(0);
  const record = [...tauriHost.studio.projectsById.values()].find(project => project.editor);
  expect(record?.projectDir).toContain('/drafts/editor/');
  expect(tauriHost.getInvocations('studio_project_create').at(-1)?.args).toMatchObject({ thread_id: record?.threadId, editor: true });
  await page.reload();
  await page.getByRole('button', { name: 'Motion Bot', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Open draft', exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('studio_project_open').at(-1)?.args).toMatchObject({ editor_project_id: record?.projectId });
  const other = await tauriHost.invoke('console', 'studio_project_create', {
    thread_id: record!.threadId, title: 'Bot draft', draft: true, editor: true,
  }) as { projectId: string };
  await editor.getByRole('button', { name: 'Open draft', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Open draft', exact: true });
  await picker.getByRole('button', { name: /^Bot draft/ }).click();
  await expect(picker).toBeHidden();
  await expect(editor.getByRole('button', { name: 'Bot draft', exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('studio_project_open').at(-1)?.args).toMatchObject({
    thread_id: record?.threadId, editor_project_id: other.projectId, draft: true,
  });
});

test('sends from the bot Editor and returns to that bot session', async ({ page, tauriHost }) => {
  await createBotVideo(page, 'Motion Bot');
  const editor = page.getByTestId('editor-view');
  const botChat = page.getByRole('dialog', { name: 'Sending this message to Motion Bot', exact: true });
  await expect(botChat).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close editor chat', exact: true }).locator('.bot-avatar')).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Open draft', exact: true })).toBeVisible();
  const prompt = botChat.getByRole('textbox', { name: 'Task for coding agent' });
  const send = botChat.getByRole('button', { name: 'Send task', exact: true });
  await prompt.fill('Plan a motion study.');
  await expect(send).toBeEnabled();
  await send.click();
  const botId = tauriHost.getInvocations('harness_personal_bot_create')[0]?.args.conversation_id;
  await expect.poll(() => tauriHost.getInvocations('harness_session_send').at(-1)?.args).toMatchObject({
    conversation_id: botId, display_text: 'Plan a motion study.', text: expect.stringContaining('video_* tools only'),
  });
  await expect(botChat.getByText('Processed: Plan a motion study.', { exact: true })).toBeVisible();

  await editor.getByRole('button', { name: 'Untitled video', exact: true }).click();
  const name = editor.getByRole('textbox', { name: 'Video title' });
  await name.fill('Motion study');
  await name.press('Enter');
  await expect(editor.getByRole('button', { name: 'Motion study', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Save video', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Video saved', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open editor chat', exact: true }).click();
  await botChat.getByRole('button', { name: 'Back to bot', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByLabel('Bot header', { exact: true })).toContainText('Motion Bot');
  await expect(page.getByRole('button', { name: 'Toggle bot sidebar', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Processed: Plan a motion study.', { exact: true })).toBeVisible();
});

test('generates music, voice, and sound effects through the Editor chat attachment', async ({ page, tauriHost }, testInfo) => {
  tauriHost.overrideCommand('studio_media_models', async ({ kind }) => ({
    updated_at: '2026-11-22T00:00:00Z',
    default: `test-${kind}`,
    models: [{ ref: `test-${kind}`, name: `Preview ${kind}`, maker: 'Test', kind, rank: 1, price: { estimate: 'unavailable' }, params: {} }],
  }));
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();

  const chat = page.getByRole('dialog', { name: 'Editor chat', exact: true });
  const attachment = chat.getByRole('button', { name: 'Generate audio', exact: true });
  const audio = chat.getByRole('dialog', { name: 'Generate audio', exact: true });
  const cases = [
    { kind: 'music', tab: 'Music', field: 'Music prompt', textKey: 'prompt', button: 'Generate music', prompt: 'A quiet piano bed' },
    { kind: 'voice', tab: 'Voice', field: 'Voice script', textKey: 'text', button: 'Generate voice', prompt: 'Welcome to Exec.' },
    { kind: 'sfx', tab: 'SFX', field: 'Sound effect prompt', textKey: 'prompt', button: 'Generate sound effect', prompt: 'A soft camera click' },
  ];
  await expect(attachment).toBeVisible();
  const record = [...tauriHost.studio.projectsById.values()].find(project => project.editor);
  expect(record?.projectId).toBeTruthy();

  for (const [index, entry] of cases.entries()) {
    await attachment.click();
    await audio.getByText(entry.tab, { exact: true }).click();
    await expect(audio.getByRole('radio', { name: entry.tab, exact: true })).toBeChecked();
    const model = audio.getByRole('combobox', { name: 'Model', exact: true });
    await expect(model).toBeHidden();
    await audio.getByRole('textbox', { name: entry.field }).fill(entry.prompt);
    await expect(chat).toBeVisible();
    if (index === 0) {
      await page.screenshot({ path: testInfo.outputPath('editor-audio.png') });
      await audio.getByRole('button', { name: 'Audio settings', exact: true }).click();
      await expect(model).toBeVisible();
      await expect(model).toHaveValue('test-music');
      await page.screenshot({ path: testInfo.outputPath('editor-audio-settings.png') });
    }
    await audio.getByRole('button', { name: entry.button, exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('studio_generate_audio').length).toBe(index + 1);
    expect(tauriHost.getInvocations('studio_generate_audio').at(-1)?.args).toMatchObject({
      project_id: record?.projectId,
      request: { kind: entry.kind, [entry.textKey]: entry.prompt, model: `test-${entry.kind}`, place: { start: 0 } },
    });
    await expect(audio).toBeHidden();
    await expect(chat).toBeVisible();
  }
});

test('adds an editable Interface Showcase block and updates the preview from the inspector', async ({ page }, testInfo) => {
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  await editor.getByRole('navigation', { name: 'Sources' }).getByRole('button', { name: 'Motion', exact: true }).click();
  const gallery = editor.getByRole('region', { name: 'Motion block gallery' });
  await gallery.getByRole('searchbox', { name: 'Search motion blocks' }).fill('Interface Showcase');
  await gallery.getByRole('button', { name: 'Add Interface Showcase at playhead' }).click();
  const inspector = editor.getByRole('complementary', { name: 'Timeline inspector' });
  const headline = inspector.getByRole('textbox', { name: 'Headline', exact: true });
  await expect(headline).toHaveValue('Make progress visible.');
  await headline.fill('Ship the next release.');
  await headline.press('Tab');

  const previewTitle = () => page.frames().find((frame) => frame.url() === 'about:srcdoc')?.locator('h1').textContent();
  await expect.poll(previewTitle).toBe('Ship the next release.');
  await editor.getByRole('button', { name: 'Play', exact: true }).click();
  const preview = editor.getByTestId('timeline-player-surface').locator('hyperframes-player');
  const seconds = () => preview.evaluate((el) => (el as HTMLElement & { currentTime: number }).currentTime);
  await expect.poll(seconds).toBeGreaterThan(2);
  await editor.screenshot({ path: testInfo.outputPath('editor-motion-showcase.png') });
});
