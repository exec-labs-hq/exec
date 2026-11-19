import { expect, test } from '../fixtures/test.js';

test('keeps the same Bot conversation through setup edits, an agent change, and Voice delivery', async ({ page, tauriHost }) => {
  await page.goto('/console.html');
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Create bot', exact: true });
  await setup.getByLabel('Name', { exact: true }).fill('Research Bot');
  await setup.getByLabel('Description', { exact: true }).fill('Check primary sources.');
  await setup.getByRole('radio', { name: 'Mint', exact: true }).click();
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
    title: 'Research Bot', description: 'Check primary sources.', appearance: 'mint',
    harness_id: 'codex', model_id: 'gpt-5.2-mini',
  });
  const conversationId = creation.conversation_id;
  const composer = page.getByRole('form', { name: 'Prompt composer' });
  await expect(composer.getByRole('button', { name: 'Selected model: GPT-5.2 Mini, effort: Low' })).toBeVisible();
  await expect(page.getByRole('heading', { name: "Hi, I'm Research Bot." })).toBeVisible();
  expect(tauriHost.getInvocations('harness_session_send')).toHaveLength(0);

  await page.getByRole('main').getByRole('button', { name: 'Edit Research Bot', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit bot', exact: true });
  await expect(edit.getByLabel('Description', { exact: true })).toHaveValue('Check primary sources.');
  await expect(edit.getByRole('button', { name: 'Reasoning effort: Low' })).toBeVisible();
  await edit.getByLabel('Description', { exact: true }).fill('Use primary sources and explain uncertainty.');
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
