import { act } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { deferred, makeReady, mountSession } from './personal-session-fixture.js';

const calls = vi.hoisted(() => ({ update: vi.fn(), create: vi.fn(), resume: vi.fn(), send: vi.fn() }));
vi.mock('../../../platform/tauri/harness/personal-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/tauri/harness/personal-identity.js')>(), harnessPersonalEngineUpdate: calls.update,
}));
vi.mock('../../../platform/tauri/harness/sessions.js', () => ({ createHarnessSession: calls.create,
  resumeHarnessSession: calls.resume, sendHarnessText: calls.send, invokeHarnessCommand: vi.fn() }));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({ openHarnessConversation: vi.fn() }));
const selection = { harnessId: 'copilot', modelId: 'selected-model' };
const result = { ok: true as const, identity: { conversationId: 'bot', scopeId: 'bot', ...selection,
  title: 'Research', description: 'Use evidence.', appearance: { preset: 'teal' as const, isDefault: false } } };
beforeEach(() => { vi.resetAllMocks(); calls.update.mockResolvedValue(result); calls.send.mockResolvedValue({ op: 'acknowledged' }); });

test('changing an engine retains the bot ID and history, invalidates readiness and resumes that same bot', async () => {
  const f = await mountSession();
  try {
    f.cache.current.bot = makeReady('bot');
    const next = { ...makeReady('bot'), binding: { ...makeReady('bot').binding, ...selection, bindingGeneration: 2 } };
    calls.resume.mockResolvedValue(next);
    await act(async () => f.session.changeTaskEngine('bot', selection));
    expect(calls.update).toHaveBeenCalledExactlyOnceWith('bot', selection);
    expect(f.cache.current.bot).toBeUndefined();
    const update = f.options.setRestoredConversationSnapshots.mock.calls[0]?.[0] as (current: Record<string, HarnessConversationSnapshot>) => Record<string, HarnessConversationSnapshot>;
    const snapshot = { binding: { id: 'bot', harnessId: 'pi', selectedModelId: null, title: 'Research' },
      items: [{ id: 'earlier-question' }], turns: [{ id: 'earlier-answer' }] } as unknown as HarnessConversationSnapshot;
    const updated = update({ bot: snapshot }).bot!;
    expect(updated.binding).toMatchObject({ id: 'bot', harnessId: 'copilot', selectedModelId: 'selected-model', title: 'Research' });
    expect(updated.items).toBe(snapshot.items); expect(updated.turns).toBe(snapshot.turns);
    const ready = await f.session.ensureVoiceTaskSession('bot', { conversationId: 'bot', ...selection }, 'same-bot', 'next-message');
    expect(ready.binding).toMatchObject({ sessionId: 'bot', ...selection });
    expect(calls.create).not.toHaveBeenCalled();
    expect(f.options.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(f.options.setRouteDirect).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});

test('busy or failed changes keep the previous canonical engine and can be retried', async () => {
  const f = await mountSession();
  try {
    const original = makeReady('bot'); f.cache.current.bot = original;
    calls.update.mockRejectedValueOnce(new Error('Wait for this bot to finish its current task.'));
    await expect(f.session.changeTaskEngine('bot', selection)).rejects.toThrow('current task');
    expect(f.cache.current.bot).toBe(original);
    expect(f.options.setRestoredConversationSnapshots).not.toHaveBeenCalled();
    await act(async () => f.session.changeTaskEngine('bot', selection));
    expect(calls.update).toHaveBeenCalledTimes(2);
  } finally { await f.unmount(); }
});

test('an account change fences a late engine result from renderer state and readiness', async () => {
  const f = await mountSession(); const waiting = deferred<typeof result>();
  try {
    calls.update.mockReturnValue(waiting.promise);
    const work = f.session.changeTaskEngine('bot', selection).catch(error => error);
    f.options.userId = 'account-b'; await f.render();
    await act(async () => waiting.resolve(result));
    expect(await work).toMatchObject({ name: 'cancelled' });
    expect(f.options.setRestoredConversationSnapshots).not.toHaveBeenCalled();
    expect(f.options.refreshTasks).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});

test('parallel choices cannot race updates to one bot', async () => {
  const f = await mountSession(); const waiting = deferred<typeof result>();
  try {
    calls.update.mockReturnValue(waiting.promise);
    const first = f.session.changeTaskEngine('bot', selection);
    await expect(f.session.changeTaskEngine('bot', { harnessId: 'codex', modelId: null })).rejects.toThrow('already in progress');
    expect(calls.update).toHaveBeenCalledOnce();
    await act(async () => waiting.resolve(result)); await first;
  } finally { await f.unmount(); }
});

test('new typed and spoken preparation wait until the engine choice has settled', async () => {
  const f = await mountSession(); const waiting = deferred<typeof result>();
  try {
    calls.update.mockReturnValue(waiting.promise);
    const change = f.session.changeTaskEngine('bot', selection);
    const request = { conversationId: 'bot', harnessId: 'pi', modelId: null };
    await expect(f.session.ensureVoiceTaskSession('bot', request, 'same-bot', 'message')).rejects.toThrow('agent is changing');
    await expect(f.session.ensureTaskHarnessSession('bot', request, true)).rejects.toThrow('agent is changing');
    expect(calls.resume).not.toHaveBeenCalled(); expect(calls.create).not.toHaveBeenCalled();
    await act(async () => waiting.resolve(result)); await change;
  } finally { await f.unmount(); }
});

test('a delayed old resume cannot poison readiness after the engine update', async () => {
  const f = await mountSession(); const old = deferred<ReturnType<typeof makeReady>>();
  try {
    calls.resume.mockReturnValueOnce(old.promise);
    const preparing = f.session.ensureVoiceTaskSession('bot', { conversationId: 'bot', harnessId: 'pi', modelId: null }, 'same-bot', 'old-message').catch(error => error);
    await f.session.changeTaskEngine('bot', selection);
    await act(async () => old.resolve(makeReady('bot')));
    expect(await preparing).toBeInstanceOf(Error);
    expect(f.cache.current.bot).toBeUndefined();
    // A shared warmup owner may still finish its independent old request later.
    f.cache.current.bot = makeReady('bot');
    const next = { ...makeReady('bot'), binding: { ...makeReady('bot').binding, ...selection, bindingGeneration: 2 } };
    calls.resume.mockResolvedValue(next);
    const ready = await f.session.ensureVoiceTaskSession('bot', { conversationId: 'bot', ...selection }, 'same-bot', 'new-message');
    expect(ready.binding).toMatchObject({ sessionId: 'bot', ...selection, bindingGeneration: 2 });
    expect(calls.create).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});

test('a stale foreground bot selection cannot fall through to creating another conversation', async () => {
  const f = await mountSession();
  try {
    f.options.activeTaskConversationId = 'bot'; f.options.activeTaskPurpose = 'personal'; f.options.activeTaskReady = makeReady('bot'); await f.render();
    await expect(f.session.ensureTaskHarnessSession('bot', { conversationId: 'bot', ...selection }, true)).rejects.toThrow('agent changed');
    expect(calls.create).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});

test('spoken sends carry the prepared engine generation so native can refuse stale delivery', async () => {
  const f = await mountSession();
  try {
    const prepared = makeReady('bot'); calls.resume.mockResolvedValue(prepared);
    const ready = await f.session.ensureVoiceTaskSession('bot', { conversationId: 'bot', harnessId: 'pi', modelId: null }, 'same-bot', 'message');
    await f.session.submitTaskHarnessText('Follow up', [], 'Follow up', ready);
    expect(calls.send.mock.lastCall?.[6]).toMatchObject({ expectedHarnessId: 'pi', expectedModelId: null, expectedBindingGeneration: 1 });
  } finally { await f.unmount(); }
});

test('an old prepared message stays invalid after switching away and back to the same engine', async () => {
  const f = await mountSession();
  try {
    calls.resume.mockResolvedValue(makeReady('bot'));
    const ready = await f.session.ensureVoiceTaskSession('bot', { conversationId: 'bot', harnessId: 'pi', modelId: null }, 'same-bot', 'old-message');
    await f.session.changeTaskEngine('bot', selection);
    calls.update.mockResolvedValue({ ...result, identity: { ...result.identity, harnessId: 'pi', modelId: null } });
    await f.session.changeTaskEngine('bot', { harnessId: 'pi', modelId: null });
    await expect(f.session.submitTaskHarnessText('Old message', [], 'Old message', ready)).rejects.toThrow('agent changed');
    expect(calls.send).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});
