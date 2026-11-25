import { seedEditorCut } from '../fixtures/editor-timeline.js';
import { expect, test } from '../fixtures/test.js';
import { toasts } from '../fixtures/toasts.js';
import { openMainWorktree } from './studio-helpers.js';

test('Back leaves an open video without an error and Forward restores it', async ({ page, tauriHost }) => {
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  const projectId = await seedEditorCut(editor, tauriHost, 'agent-relay');
  const clip = editor.getByRole('button', { name: /^Dispersed terminals,/ });
  await expect(clip).toBeVisible();
  const close = tauriHost.holdCommand('studio_project_close');
  try {
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    expect(await close.waitForCall).toMatchObject({ project_id: projectId });
    await expect(editor).toBeHidden();
    await expect(toasts(page).getByText("This video couldn't open.", { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Forward', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Forward', exact: true })).toBeDisabled();
    await expect(editor.getByRole('status', { name: 'Closing. One moment.' })).toBeVisible();
    await expect(page.getByText("This video couldn't open.", { exact: true }).first()).toBeHidden();
  } finally {
    close.release();
  }
  expect(await close.waitForSettlement).toMatchObject({ ok: true });
  await expect(clip).toBeVisible();
  expect(tauriHost.getInvocations('studio_project_open')).toHaveLength(2);
});

test('Back restores the same video after an in-flight workspace close', async ({ page, tauriHost }) => {
  const first = tauriHost.state.workspace.threads[0]!;
  tauriHost.state.workspace.threads.push({
    ...first, id: 'wt-second', title: 'Second workspace', branch: 'wt-second',
    worktreePath: '/workspace/.exec-threads/repo-1/wt-second',
  });
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  const projectId = await seedEditorCut(editor, tauriHost, 'agent-relay');
  const clip = editor.getByRole('button', { name: /^Dispersed terminals,/ });
  await expect(clip).toBeVisible();
  const original = tauriHost.getInvocations('studio_project_open').at(-1)!.args;
  const close = tauriHost.holdCommand('studio_project_close');
  try {
    const sidebar = page.getByRole('button', { name: 'Expand sidebar', exact: true });
    if (await sidebar.isVisible()) await sidebar.click();
    await page.getByText('Second workspace', { exact: true }).first().click();
    expect(await close.waitForCall).toMatchObject({ project_id: projectId, client_id: original.client_id });
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Forward', exact: true })).toBeEnabled();
    await page.getByRole('tab', { name: 'Untitled video, video editor', exact: true }).click();
    await expect(editor.getByRole('status', { name: 'Closing. One moment.' })).toBeVisible();
    await expect(page.getByText("This video couldn't open.", { exact: true }).first()).toBeHidden();
    expect(tauriHost.getInvocations('studio_project_open')).toHaveLength(1);
  } finally {
    close.release();
  }
  expect(await close.waitForSettlement).toMatchObject({ ok: true });
  await expect(clip).toBeVisible();
  await expect.poll(() => tauriHost.getInvocations('studio_project_open').length).toBe(2);
  const restored = tauriHost.getInvocations('studio_project_open').at(-1)!.args;
  expect(restored).toMatchObject({ thread_id: 'wt-main', editor_project_id: projectId, draft: true });
  expect(restored.client_id).not.toBe(original.client_id);
  expect(tauriHost.getInvocations('studio_project_close')).toHaveLength(1);
});

test('plays Agent platform and keeps the synced editor chat and voice usable', async ({ page, tauriHost }, testInfo) => {
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();

  const editor = page.getByTestId('editor-view');
  const chat = page.getByRole('dialog', { name: 'Editor chat', exact: true });
  const launcher = page.getByRole('button', { name: 'Open editor chat', exact: true });
  await expect(chat.getByRole('button', { name: /^Synced to / })).toBeVisible();
  await seedEditorCut(editor, tauriHost, 'agent-platform');

  await expect(editor.getByText('Connected Systems Graph', { exact: true })).toBeVisible();
  const preview = editor.getByTestId('timeline-player-surface');
  const player = preview.locator('hyperframes-player');
  await expect(player).toBeVisible();
  const seconds = () => player.evaluate((element) => (element as HTMLElement & { currentTime: number }).currentTime);
  if (!await chat.isVisible()) await launcher.click();
  await expect(chat).toBeVisible();
  await editor.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(chat).toBeHidden();
  await expect.poll(seconds).toBeGreaterThan(0.5);
  await editor.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('editor-timeline.png') });

  await expect(launcher.locator('img')).toBeVisible();
  await launcher.click();
  await expect(chat.getByRole('button', { name: /^Synced to / })).toBeVisible();

  await preview.click();
  await expect(chat).toBeHidden();
  await launcher.click();
  const clip = editor.getByRole('button', { name: /^Connected Systems Graph,/ });
  await clip.click();
  await expect(clip).toHaveAttribute('aria-pressed', 'true');
  await expect(chat).toBeHidden();
  await launcher.click();

  await chat.getByRole('button', { name: /^Selected model:/ }).click();
  await chat.getByTitle('Choose model', { exact: true }).click();
  await chat.getByRole('listbox', { name: 'Choose model' }).getByRole('option', { name: 'GPT-5.2 Mini' }).click();
  await chat.getByRole('button', { name: 'New chat', exact: true }).click();
  const chatModel = chat.getByRole('button', { name: /^Selected model: GPT-5.2 Mini/ });
  await chatModel.click();
  const chatEffort = chat.getByRole('slider', { name: 'Reasoning effort for GPT-5.2 Mini' });
  await chatEffort.press('Home');
  await expect(chatEffort).toHaveAttribute('aria-valuetext', 'Low');
  await chatModel.click();

  const prompt = chat.getByRole('textbox', { name: 'Task for coding agent' });
  await prompt.fill('Summarize the motion in this video.');
  await prompt.press('Enter');
  await expect(chat.getByText('Processed: Summarize the motion in this video.', { exact: true })).toBeVisible();
  const typed = tauriHost.getInvocations('harness_session_send').at(-1)?.args;
  expect(typed).toMatchObject({
    display_text: 'Summarize the motion in this video.',
    effort: 'low',
    text: expect.stringContaining('video_* tools only'),
  });

  await tauriHost.emit('state:changed', { state: 'idle', mode: null, session_id: null });
  tauriHost.failNext('wake', { code: 'voice_unavailable', message: 'Simulated audio failure' });
  await chat.getByRole('button', { name: 'Start voice', exact: true }).click();
  await expect(toasts(page).getByText("Couldn't start voice. Use the voice button to try again.", { exact: true })).toBeVisible();
  await toasts(page).getByRole('button', { name: 'Dismiss Voice needs attention', exact: true }).click();
  await expect(toasts(page).getByRole('alert')).toHaveCount(0);

  await chat.getByRole('button', { name: 'Start voice', exact: true }).click();
  const voice = page.getByTestId('voice-huddle-dock');
  await expect(voice).toBeVisible();
  await expect(voice.getByRole('button', { name: 'Change agent. Now Codex, GPT-5.2 Mini.' })).toBeVisible();
  const place = voice.getByRole('button', { name: /Change where work goes\. Now exec-monorepo/ });
  await expect(place).toBeVisible();
  await place.click();
  const selectedPlace = page.getByRole('listbox', { name: 'Choose destination' }).getByRole('option', { name: 'exec-monorepo', exact: true });
  await expect(selectedPlace).toHaveAttribute('aria-selected', 'true');
  await selectedPlace.click();
  await expect(chat).toBeHidden();
  const voiceModel = voice.getByRole('button', { name: 'Change model and effort. Now GPT-5.2 Mini, Low effort.' });
  await voiceModel.click();
  await expect(page.getByRole('slider', { name: 'Reasoning effort for GPT-5.2 Mini' })).toHaveAttribute('aria-valuetext', 'Low');
  await voiceModel.click();
  const invocations = tauriHost.getInvocations();
  const bind = invocations.findLastIndex(entry => entry.command === 'bind_voice_conversation');
  const wake = invocations.findLastIndex(entry => entry.command === 'wake');
  expect(bind).toBeGreaterThanOrEqual(0);
  expect(bind).toBeLessThan(wake);
  expect(invocations[bind]?.args).toEqual({ conversation_id: typed?.conversation_id });
  expect(invocations[wake]?.args).toEqual({ mode: 'hands_free' });

  const spoken = 'Adjust the transition.';
  await tauriHost.emit('voice:transcript', {
    messageId: 'editor-voice-proof', delegationId: 'editor-voice-delegation',
    text: spoken, createdAt: Date.now(), conversationId: typed?.conversation_id,
  });
  await expect.poll(() => tauriHost.getInvocations('harness_session_send').at(-1)?.args).toMatchObject({
    conversation_id: typed?.conversation_id,
    display_text: spoken,
    effort: 'low',
    text: expect.stringContaining('video_* tools only'),
  });
  await launcher.click();
  await expect(chat.getByText(`Processed: ${spoken}`, { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('editor-voice-sidebar.png') });
  await voice.getByRole('button', { name: 'End call', exact: true }).click();
  await expect(voice).toBeHidden();
  await expect(chat).toBeHidden();

  await launcher.click();
  await page.screenshot({ path: testInfo.outputPath('editor-chat.png') });
  await chat.getByRole('button', { name: 'Dismiss editor chat', exact: true }).click();
  await expect(chat).toBeHidden();
  await expect(launcher).toBeFocused();
});

test('reopens a kept Editor draft from the project Editor without listing Canvas drafts', async ({ page, tauriHost }) => {
  await openMainWorktree(page);
  const createEditor = async () => {
    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  };
  await createEditor();
  const editor = page.getByTestId('editor-view');
  await editor.getByRole('button', { name: 'Untitled video', exact: true }).click();
  const title = editor.getByRole('textbox', { name: 'Video title' });
  await title.fill('Draft cut');
  await title.press('Enter');
  await editor.getByRole('button', { name: 'Add to cut' }).click();
  await page.getByRole('menuitem', { name: 'Scene', exact: true }).click();
  await expect(editor.getByRole('button', { name: /^Editable Scene,/ })).toBeVisible();
  await page.getByRole('button', { name: 'Close Draft cut', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Keep as draft', exact: true }).click();
  await expect(editor).toBeHidden();
  const draft = [...tauriHost.studio.projectsById.values()].find(project => project.editor)!;
  await tauriHost.invoke('console', 'studio_project_create', { thread_id: draft.threadId, title: 'Canvas draft', draft: true });

  await createEditor();
  await editor.getByRole('button', { name: 'Open draft', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Open draft', exact: true });
  const draftRow = picker.getByRole('button', { name: /^Draft cut/ });
  await expect(draftRow).toBeVisible();
  await expect(picker.getByRole('button', { name: /^Canvas draft/ })).toHaveCount(0);
  await draftRow.click();
  await expect(picker).toBeHidden();
  await expect(editor.getByRole('button', { name: /^Editable Scene,/ })).toBeVisible();
  expect(tauriHost.getInvocations('studio_project_open').at(-1)?.args).toMatchObject({
    editor_project_id: draft.projectId, draft: true,
  });
});

test('creates a scene in a new Editor and saves it under Editor', async ({ page, tauriHost }) => {
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  await editor.getByRole('button', { name: 'Add to cut' }).click();
  await page.getByRole('menuitem', { name: 'Scene', exact: true }).click();
  await expect(editor.getByRole('button', { name: /^Editable Scene,/ })).toBeVisible();
  await editor.getByRole('button', { name: 'Untitled video', exact: true }).click();
  const name = editor.getByRole('textbox', { name: 'Video title' });
  await name.fill('Agent Relay');
  await name.press('Enter');
  await expect(editor.getByRole('button', { name: 'Agent Relay', exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Save video', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Video saved', exact: true })).toBeVisible();
  const record = [...tauriHost.studio.projectsById.values()][0];
  expect(record?.projectDir).toMatch(/\/editor\/agent-relay$/);
});

test('keeps the transport above the default-open chat at the minimum window size', async ({ page }) => {
  await page.setViewportSize({ width: 1040, height: 680 });
  await openMainWorktree(page);
  const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true });
  if (await expand.isVisible()) await expand.click();
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();

  const chat = page.getByRole('dialog', { name: 'Editor chat', exact: true });
  const transport = page.getByTestId('editor-view').getByRole('group', { name: 'Playback', exact: true });
  await expect(chat).toBeVisible();
  await expect(transport).toBeVisible();
  const chatBox = await chat.boundingBox();
  const transportBox = await transport.boundingBox();
  expect(chatBox!.y).toBeGreaterThanOrEqual(transportBox!.y + transportBox!.height);
  await transport.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(chat).toBeHidden();
});
