import { join } from 'node:path';
import type { FakePersonalChat } from '../host/personal-resource-handlers.js';
import { expect, test } from '../fixtures/test.js';
import { appendInMonaco, pressSave } from './helpers/workspace-files.js';

test('keeps the same Bot conversation through setup edits, an agent change, and Voice delivery', async ({ page, tauriHost }) => {
  await page.goto('/console.html');
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Create bot', exact: true });
  await setup.getByLabel('Name', { exact: true }).fill('Research Bot');
  await setup.getByLabel('Instructions', { exact: true }).fill('Check primary sources.');
  await setup.getByRole('radiogroup', { name: 'Bot shape', exact: true }).getByRole('radio', { name: 'Pill', exact: true }).click();
  await setup.getByRole('radiogroup', { name: 'Bot color', exact: true }).getByRole('radio', { name: 'Mint', exact: true }).click();
  await setup.getByRole('button', { name: /^Model:/ }).click();
  await setup.getByRole('listbox', { name: 'Choose model' }).getByRole('option', { name: 'GPT-5.2 Mini' }).click();
  await setup.getByRole('button', { name: 'Reasoning effort: Medium' }).click();
  await setup.getByRole('slider').press('Home');
  await expect(setup.getByRole('slider')).toHaveAttribute('aria-valuetext', 'Low');
  await setup.getByRole('button', { name: 'Reasoning effort: Low' }).click();
  await setup.getByRole('button', { name: 'Create bot', exact: true }).click();
  await expect(setup).toBeHidden();
  const creation = tauriHost.getInvocations('harness_personal_bot_create')[0]!.args;
  expect(creation).toMatchObject({
    title: 'Research Bot', description: 'Check primary sources.', appearance: 'pill-mint',
    harness_id: 'codex', model_id: 'gpt-5.2-mini',
  });
  const conversationId = creation.conversation_id;
  const composer = page.getByRole('form', { name: 'Prompt composer' });
  await expect(composer.getByRole('button', { name: 'Selected model: GPT-5.2 Mini, effort: Low' })).toBeVisible();
  await expect(page.getByRole('heading', { name: "Hi, I'm Research Bot." })).toBeVisible();
  expect(tauriHost.getInvocations('harness_session_send')).toHaveLength(0);

  await page.getByRole('main').getByRole('button', { name: 'Edit Research Bot', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit bot', exact: true });
  await expect(edit.getByLabel('Instructions', { exact: true })).toHaveValue('Check primary sources.');
  await expect(edit.getByRole('button', { name: 'Reasoning effort: Low' })).toBeVisible();
  await edit.getByLabel('Instructions', { exact: true }).fill('Use primary sources and explain uncertainty.');
  await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(page.getByText('Use primary sources and explain uncertainty.', { exact: true })).toBeVisible();

  const input = composer.getByRole('textbox', { name: 'Task for coding agent' });
  await input.fill('Summarize the material.');
  await composer.getByRole('button', { name: 'Send task', exact: true }).click();
  await expect(page.getByText('Processed: Summarize the material.', { exact: true })).toBeVisible();
  const agent = composer.getByRole('button', { name: 'Selected agent: Codex', exact: true });
  await expect(agent).toBeEnabled();
  await agent.click();
  await composer.getByRole('listbox', { name: 'Choose coding agent' })
    .getByRole('option', { name: 'Claude Code', exact: true }).click();
  await expect(composer.getByRole('button', { name: 'Selected agent: Claude Code', exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('harness_personal_engine_update').map(call => call.args)).toEqual([
    expect.objectContaining({ conversation_id: conversationId, harness_id: 'claude_code' }),
  ]);
  await expect(page.getByText('Processed: Summarize the material.', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Talk to Research Bot', exact: true }).click();
  const call = page.getByRole('group', { name: /^Voice call\. Work goes to Research Bot\./ });
  await expect(call).toBeVisible();
  const transcript = {
    messageId: 'bot-voice-proof', delegationId: 'bot-delegation-proof',
    text: 'List the open questions.', createdAt: Date.now(),
  };
  await tauriHost.emit('voice:transcript', transcript);
  await expect(page.getByText(`Processed: ${transcript.text}`, { exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('harness_session_send').map(entry => entry.args.conversation_id))
    .toEqual([conversationId, conversationId]);
  expect(tauriHost.getInvocations('harness_personal_bot_create')).toHaveLength(1);
  await call.getByRole('button', { name: 'End call', exact: true }).click();
  await expect(call).toBeHidden();
});

test('aligns Bot actions and the divider across the Files overview', async ({ page, tauriHost }) => {
  await page.goto('/console.html');
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Create bot', exact: true });
  await setup.getByLabel('Name', { exact: true }).fill('Layout Bot');
  await setup.getByRole('button', { name: 'Create bot', exact: true }).click();
  await expect(setup).toBeHidden();

  const bot = tauriHost.state.tasks.find(task => task.title === 'Layout Bot')!;
  (tauriHost as unknown as { seedPersonalChat: (id: string, chat: FakePersonalChat) => void }).seedPersonalChat(bot.scopeId, {
    access: 'edit', files: [{ resourceId: 'doc-layout', kind: 'file', title: 'Research notes', content: 'Notes', modifiedAt: 1 }],
  });

  const header = page.getByLabel('Bot header', { exact: true });
  const panel = page.getByRole('complementary', { name: 'Bot viewer' });
  const sidebar = page.getByRole('button', { name: 'Toggle bot sidebar', exact: true });
  // An already-open overview may have fetched its empty inventory before the fixture seeded it.
  if (await panel.isVisible()) await sidebar.click();
  await sidebar.click();
  const files = panel.getByRole('region', { name: 'Files' });
  await expect(files.getByRole('button', { name: 'Research notes' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'New resource' })).toHaveCount(0);

  const talk = header.getByRole('button', { name: 'Talk to Layout Bot' });
  const edit = header.getByRole('button', { name: 'Edit Layout Bot' });
  const create = header.getByRole('button', { name: 'New resource' });
  await expect(talk).toBeVisible();
  await expect(edit).toBeVisible();
  await expect(create).toBeVisible();
  const toggle = header.getByRole('button', { name: 'Toggle bot sidebar', exact: true });
  await expect(toggle).toBeVisible();
  const [bar, mic, pencil, plus, aside, tog] = await Promise.all([
    header.boundingBox(), talk.boundingBox(), edit.boundingBox(), create.boundingBox(), panel.boundingBox(), toggle.boundingBox(),
  ]);
  if (!bar || !mic || !pencil || !plus || !aside || !tog) throw new Error('Bot overview layout is incomplete.');
  expect(mic.x + mic.width).toBeLessThan(pencil.x);
  expect(pencil.x + pencil.width).toBeLessThan(plus.x);
  expect(Math.abs(bar.x + bar.width - aside.x - aside.width)).toBeLessThan(2);
  // The sidebar toggle closes the header's trailing edge, after New resource.
  expect(plus.x + plus.width).toBeLessThan(tog.x);
  expect(bar.x + bar.width - tog.x - tog.width).toBeLessThan(24);
  expect(aside.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
  expect(await header.evaluate(node => getComputedStyle(node).borderBottomWidth)).toBe('1px');

  const captures = process.env.EXEC_BOT_HEADER_QA_CAPTURE_DIR;
  if (captures) {
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.screenshot({ path: join(captures, 'bot-overview-header.png'), scale: 'css' });
  }
  await create.click();
  const menu = page.getByRole('menu', { name: 'New resource' });
  await expect(menu.getByRole('menuitem')).toHaveText(['New markdown', 'New browser', 'New canvas', 'New editor', 'New artifact']);
  if (captures) await page.screenshot({ path: join(captures, 'bot-create-menu.png'), scale: 'css' });
});

test('creates and saves Bot Markdown, opens a private draft artifact, and browses in the Bot panel', async ({ page, tauriHost }) => {
  await page.goto('/console.html');
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Create bot', exact: true });
  await setup.getByLabel('Name', { exact: true }).fill('Workspace Bot');
  await setup.getByRole('button', { name: 'Create bot', exact: true }).click();
  await expect(setup).toBeHidden();
  const bot = tauriHost.state.tasks.find((task) => task.title === 'Workspace Bot')!;
  const panel = page.getByRole('complementary', { name: 'Bot viewer' });
  const create = async (action: string) => {
    await page.getByRole('button', { name: 'New resource', exact: true }).click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
  };

  await create('New markdown');
  await expect(panel.getByRole('tab', { name: 'Document: Untitled.md', exact: true })).toBeVisible();
  await expect(page.getByLabel('Bot header', { exact: true }).getByRole('button', { name: 'Toggle bot sidebar' })).toHaveCount(0);
  await expect(page.locator('.win-nav').getByRole('button', { name: 'Toggle bot sidebar', exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('personal_resource_create_markdown').at(-1)?.args).toEqual({ thread_id: bot.scopeId });
  await appendInMonaco(page, '# Private Bot notes');
  await pressSave(page);
  await expect.poll(() => tauriHost.getInvocations('personal_resource_save').at(-1)?.args).toMatchObject({
    thread_id: bot.scopeId, content: '# Private Bot notes', resource_id: expect.stringMatching(/^file_/),
  });
  await expect(panel.getByRole('tab', { name: 'Document: Untitled.md', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Close Untitled.md', exact: true }).click();
  await panel.getByRole('region', { name: 'Files' }).getByRole('button', { name: 'Untitled.md', exact: true }).click();
  await expect(panel.locator('.monaco-editor')).toContainText('Private Bot notes');

  await create('New artifact');
  await expect(panel.getByRole('tab', { name: 'Artifact: Untitled artifact, unsaved changes', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Artifact actions', exact: true })).toBeVisible();
  expect(tauriHost.getInvocations('artifact_project_create').at(-1)?.args).toMatchObject({ thread_id: bot.scopeId, draft: true });

  await create('New browser');
  const address = panel.getByRole('textbox', { name: 'Address', exact: true });
  await expect(address).toBeVisible();
  await address.fill('https://example.com/');
  await address.press('Enter');
  await expect.poll(() => tauriHost.getInvocations('browser_create').at(-1)?.args).toMatchObject({
    url: 'https://example.com/', task: true,
  });
  expect(tauriHost.getInvocations('create_markdown_file')).toHaveLength(0);

  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Plans', exact: true }).click();
  await expect(page.locator('#root')).toHaveAttribute('data-titlebar', 'sidebar');
});
