import { beforeEach, expect, test, vi } from 'vitest';
import { deferred, makeReady, mountSession, request, snapshot } from './personal-session-fixture.js';

const calls = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), open: vi.fn(), resume: vi.fn() }));
vi.mock('../../../platform/tauri/harness/sessions.js', () => ({
  createHarnessSession: calls.create, invokeHarnessCommand: vi.fn(), sendHarnessText: calls.send, resumeHarnessSession: calls.resume,
}));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({ openHarnessConversation: calls.open }));
beforeEach(() => {
  vi.resetAllMocks();
  calls.create.mockImplementation(async (_s, _h, _m, _p, options) => makeReady(options.requestId));
  calls.send.mockResolvedValue({ op: 'acknowledged' });
  calls.open.mockImplementation(async (id: string) => snapshot(id));
});

test.each(['success', 'uncertain'] as const)('background %s delivery preserves navigation, draft, and Home creation state', async kind => {
  const f = await mountSession();
  try {
    const ready = await f.session.ensureVoiceTaskSession('scope', request, 'voice-selection', 'spoken-request');
    f.options.navigationKey = 'settings'; await f.render(); f.supersede();
    if (kind === 'uncertain') calls.send.mockRejectedValue({ code: 'send_delivery_unconfirmed', message: 'Saved', retryable: true });
    const send = f.session.submitTaskHarnessText('Hello', [], 'Hello', ready);
    if (kind === 'uncertain') await expect(send).rejects.toMatchObject({ code: 'send_delivery_unconfirmed' });
    else await expect(send).resolves.toBeUndefined();
    expect(calls.send).toHaveBeenCalledOnce();
    expect(f.options.setRouteDirect).not.toHaveBeenCalled();
    expect(f.options.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(f.options.setRestoredConversationSnapshots).not.toHaveBeenCalled();
    expect(f.options.setTaskWorkspaceError).not.toHaveBeenCalled();
    expect(f.pending.current).toBeNull();
  } finally { await f.unmount(); }
});

test('overlapping requests under one New bot selection share native preparation and distinct send identities', async () => {
  const f = await mountSession(); const waiting = deferred<ReturnType<typeof makeReady>>();
  calls.create.mockReturnValue(waiting.promise);
  try {
    const a = f.session.ensureVoiceTaskSession('scope', request, 'selection-a', 'request-a');
    const b = f.session.ensureVoiceTaskSession('scope', request, 'selection-a', 'request-b');
    expect(calls.create).toHaveBeenCalledOnce(); waiting.resolve(makeReady('bot-a'));
    const [readyA, readyB] = await Promise.all([a, b]);
    await f.session.submitTaskHarnessText('Same words', [], 'Same words', readyA);
    await f.session.submitTaskHarnessText('Same words', [], 'Same words', readyB);
    expect(calls.send.mock.calls[0]?.[6]).not.toEqual(calls.send.mock.calls[1]?.[6]);
    expect(f.pending.current).toBeNull();
  } finally { await f.unmount(); }
});

test('account replacement fences a prepared background request before delivery', async () => {
  const f = await mountSession();
  try {
    const ready = await f.session.ensureVoiceTaskSession('scope', request, 'selection-a', 'request-a');
    f.options.userId = 'account-b'; await f.render();
    await expect(f.session.submitTaskHarnessText('Hello', [], 'Hello', ready)).rejects.toMatchObject({ name: 'cancelled' });
    expect(calls.send).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});

test('account replacement during offscreen resume cannot repopulate retired account state', async () => {
  const f = await mountSession(); const waiting = deferred<ReturnType<typeof makeReady>>();
  calls.resume.mockReturnValue(waiting.promise);
  try {
    const work = f.session.ensureVoiceTaskSession('scope', { ...request, conversationId: 'selected' }, 'selection', 'spoken');
    const outcome = work.catch(reason => reason as unknown);
    f.options.userId = 'account-b'; await f.render(); waiting.resolve(makeReady('selected'));
    expect(await outcome).toMatchObject({ name: 'cancelled' });
    expect(f.cache.current).toEqual({}); expect(f.options.resumeManagedConversation).not.toHaveBeenCalled();
    expect(calls.create).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});

test('offscreen resume accepts native default-model resolution while rejecting an explicit model mismatch', async () => {
  const f = await mountSession();
  const base = makeReady('bot-default');
  calls.resume.mockResolvedValue({ ...base, binding: { ...base.binding, modelId: 'claude-sonnet-4' } });
  try {
    const ready = await f.session.ensureVoiceTaskSession(
      'scope', { conversationId: 'bot-default', harnessId: 'pi', modelId: null }, 'selection', 'spoken',
    );
    expect(ready.binding.sessionId).toBe('bot-default');
    await expect(f.session.ensureVoiceTaskSession(
      'scope', { conversationId: 'bot-default', harnessId: 'pi', modelId: 'other-model' }, 'selection', 'spoken-2',
    )).rejects.toThrow('different agent');
  } finally { await f.unmount(); }
});
