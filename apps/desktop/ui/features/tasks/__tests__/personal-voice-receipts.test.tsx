import { beforeEach, expect, test, vi } from 'vitest';
import { deferred, makeReady, mountSession, request, snapshot } from './personal-session-fixture.js';

const calls = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), open: vi.fn(), resume: vi.fn() }));
vi.mock('../../../platform/tauri/harness/sessions.js', () => ({
  createHarnessSession: calls.create, invokeHarnessCommand: vi.fn(), sendHarnessText: calls.send, resumeHarnessSession: calls.resume,
}));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({ openHarnessConversation: calls.open }));
beforeEach(() => {
  vi.resetAllMocks();
  calls.resume.mockImplementation(async (id: string) => makeReady(id));
  calls.open.mockImplementation(async (id: string) => snapshot(id));
});

test.each([
  { code: 'conversation_busy', message: 'Busy', retryable: true },
  { code: 'send_delivery_unconfirmed', message: 'Saved', retryable: true },
  new Error('Response lost'),
])('settled background failures cannot exhaust typed or subsequent account delivery capacity: %s', async failure => {
  const f = await mountSession();
  calls.send.mockRejectedValue(failure);
  try {
    for (let n = 0; n < 40; n += 1) {
      const ready = await f.session.ensureVoiceTaskSession(request, `spoken-${n}`);
      await expect(f.session.submitTaskHarnessText(`Request ${n}`, [], `Request ${n}`, ready)).rejects.toBe(failure);
    }
    expect(calls.send).toHaveBeenCalledTimes(40);
    calls.send.mockResolvedValue({ op: 'acknowledged' });
    const typed = await f.session.ensureTaskHarnessSession(request, true);
    await expect(f.session.submitTaskHarnessText('Typed follow-up', [], 'Typed follow-up', typed)).resolves.toBeUndefined();
    f.options.userId = 'account-b'; await f.render();
    const fresh = await f.session.ensureVoiceTaskSession(request, 'new-account-request');
    await expect(f.session.submitTaskHarnessText('New account', [], 'New account', fresh)).resolves.toBeUndefined();
    expect(calls.send).toHaveBeenCalledTimes(42);
  } finally { await f.unmount(); }
});

test.each(['accepted', 'uncertain'] as const)('one spoken admission retains its exact owner and never resends after %s settlement', async status => {
  const f = await mountSession();
  const failure = { code: 'send_delivery_unconfirmed', message: 'Saved', retryable: true };
  if (status === 'accepted') calls.send.mockResolvedValue({ op: 'acknowledged' });
  else calls.send.mockRejectedValue(failure);
  try {
    const ready = await f.session.ensureVoiceTaskSession(request, 'exact-spoken-request');
    for (let n = 0; n < 2; n += 1) {
      const sending = f.session.submitTaskHarnessText('One request', [], 'One request', ready);
      if (status === 'accepted') await expect(sending).resolves.toBeUndefined();
      else await expect(sending).rejects.toBe(failure);
    }
    expect(calls.send).toHaveBeenCalledOnce();
    expect(calls.send.mock.calls[0]?.[0]).toBe('personal-chat');
    expect(calls.send.mock.calls[0]?.[6]).toEqual({ requestId: 'exact-spoken-request', expectedHarnessId: 'pi',
      expectedModelId: null, expectedBindingGeneration: 1 });
    expect(calls.open).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});

test('retired account resume promises cannot consume the replacement account admission capacity', async () => {
  const f = await mountSession(); const waiting = deferred<ReturnType<typeof makeReady>>();
  calls.resume.mockReturnValue(waiting.promise);
  const outstanding: Array<Promise<unknown>> = [];
  try {
    for (let n = 0; n < 32; n += 1) {
      outstanding.push(f.session.ensureVoiceTaskSession(request, `old-request-${n}`).catch(error => error));
    }
    f.options.userId = 'account-b'; await f.render();
    calls.resume.mockImplementation(async (id: string) => makeReady(id));
    await expect(f.session.ensureVoiceTaskSession(request, 'replacement-request'))
      .resolves.toMatchObject({ binding: { sessionId: 'personal-chat' } });
  } finally {
    waiting.resolve(makeReady('retired-owner'));
    await Promise.all(outstanding);
    await f.unmount();
  }
});
