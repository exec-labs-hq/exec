import { expect, test } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

test('an engine change updates the existing bot fixture and retains its identity and ledger', async () => {
  const host = new PlaywrightTauriHost();
  const id = '751026a8-b225-4b10-bb78-632b1b91881e';
  try {
    await host.invoke('console', 'harness_personal_bot_create', { conversation_id: id,
      harness_id: 'codex', model_id: 'gpt-5.2-codex', title: 'Research', description: 'Use evidence.', appearance: 'teal' });
    await expect(host.invoke('console', 'personal_resource_list', { thread_id: id }))
      .resolves.toMatchObject({ threadId: id, access: 'edit', resources: [] });
    await host.invoke('console', 'harness_session_send', { conversation_id: id, text: 'Find evidence.' });
    await expect.poll(() => host.invoke('console', 'harness_conversation_open', { conversation_id: id }))
      .toMatchObject({ binding: { state: 'idle' }, items: [{ textContent: 'Find evidence.' }, { textContent: 'Processed: Find evidence.' }] });
    const before = await host.invoke('console', 'harness_conversation_open', { conversation_id: id });
    const changed = await host.invoke('console', 'harness_personal_engine_update', {
      conversation_id: id, harness_id: 'claude_code', model_id: 'claude-opus-4-5',
    });
    expect(changed).toMatchObject({ ok: true, identity: { conversationId: id, title: 'Research', description: 'Use evidence.',
      appearance: { preset: 'teal' }, harnessId: 'claude_code', modelId: 'claude-opus-4-5' } });
    const after = await host.invoke('console', 'harness_conversation_open', { conversation_id: id });
    expect(after).toMatchObject({ binding: { id, harnessId: 'claude_code', selectedModelId: 'claude-opus-4-5' } });
    expect((after as { items: unknown[] }).items).toEqual((before as { items: unknown[] }).items);
    expect(await host.invoke('console', 'harness_session_resume', { conversation_id: id }))
      .toMatchObject({ binding: { sessionId: id, harnessId: 'claude_code', modelId: 'claude-opus-4-5' } });
  } finally { await host.dispose(); }
});

test('project sessions leave the bot list unchanged and the page has no shared scope', async () => {
  const host = new PlaywrightTauriHost();
  try {
    const before = await host.invoke('console', 'load_tasks');
    expect(before).toEqual({ tasks: expect.any(Array), nextCursor: null });

    const args = { harness_id: 'codex', model_id: 'gpt-5.2-codex' };
    await expect(host.invoke('console', 'harness_session_create', { ...args, thread_id: 'wt-main' }))
      .resolves.toMatchObject({ binding: { threadId: 'wt-main' } });
    await expect(host.invoke('console', 'harness_session_create', { ...args, thread_id: '__task__' }))
      .rejects.toThrow();
    expect(await host.invoke('console', 'load_tasks')).toEqual(before);
  } finally { await host.dispose(); }
});
