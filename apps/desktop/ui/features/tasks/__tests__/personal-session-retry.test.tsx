import { beforeEach, expect, test, vi } from 'vitest';
import { makeReady, mountSession, request, snapshot } from './personal-session-fixture.js';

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

test('lost reply after completed first send replays one canonical request instead of executing twice', async () => {
  const f = await mountSession();
  const completed = new Set<string>();
  let executions = 0;
  calls.send.mockImplementation(async (...args: unknown[]) => {
    const identity = (args[6] as { requestId: string } | undefined)?.requestId ?? crypto.randomUUID();
    if (completed.has(identity)) return { op: 'acknowledged' };
    completed.add(identity); executions += 1;
    throw new Error('Completed native send, renderer reply lost');
  });
  try {
    const ready = await f.session.ensureTaskHarnessSession(request, true);
    await expect(f.session.submitTaskHarnessText('Do work', [{ text: 'a' }], 'Display', ready, 'high')).rejects.toThrow('reply lost');
    const retry = await f.session.ensureTaskHarnessSession(request, true);
    await expect(f.session.submitTaskHarnessText('Do work', [{ text: 'a' }], 'Display', retry, 'high')).resolves.toBeUndefined();
    expect(executions).toBe(1);
    expect(calls.send.mock.calls[0]?.[6]).toEqual({ requestId: expect.any(String), expectedHarnessId: 'pi',
      expectedModelId: null, expectedBindingGeneration: 1 });
    expect(calls.send.mock.calls[1]?.[6]).toEqual(calls.send.mock.calls[0]?.[6]);
    expect(f.options.setRouteDirect).toHaveBeenCalledWith('live');
  } finally { await f.unmount(); }
});

test.each(['pending', 'failed'])('%s native dispatch opens saved chat with recovery and preserves rejection', async () => {
  const f = await mountSession();
  const unconfirmed = { code: 'send_delivery_unconfirmed', message: 'Saved', retryable: true };
  calls.send.mockRejectedValueOnce(new Error('Response lost')).mockRejectedValueOnce(unconfirmed);
  try {
    const ready = await f.session.ensureTaskHarnessSession(request, true);
    await expect(f.session.submitTaskHarnessText('Work', [], 'Work', ready)).rejects.toThrow();
    await expect(f.session.submitTaskHarnessText('Work', [], 'Work', ready)).rejects.toMatchObject(unconfirmed);
    expect(calls.send.mock.calls[0]?.[6]).toEqual({ requestId: expect.any(String), expectedHarnessId: 'pi',
      expectedModelId: null, expectedBindingGeneration: 1 });
    expect(calls.send.mock.calls[1]?.[6]).toEqual(calls.send.mock.calls[0]?.[6]);
    expect(f.options.setRouteDirect).toHaveBeenCalledWith('live');
    expect(f.options.setTaskWorkspaceError).toHaveBeenLastCalledWith('Your message is saved. Check this chat before sending it again.');
  } finally { await f.unmount(); }
});

test('known successful next message gets a fresh identity', async () => {
  const f = await mountSession();
  calls.send.mockResolvedValue({ op: 'acknowledged' });
  try {
    const ready = await f.session.ensureTaskHarnessSession(request, true);
    await f.session.submitTaskHarnessText('Hello', [], 'Hello', ready);
    await f.session.submitTaskHarnessText('Hello', [], 'Hello', ready);
    const first = calls.send.mock.calls[0]?.[6] as { requestId: string };
    const second = calls.send.mock.calls[1]?.[6] as { requestId: string };
    expect(first).toEqual({ requestId: expect.any(String), expectedHarnessId: 'pi', expectedModelId: null, expectedBindingGeneration: 1 });
    expect(second.requestId).not.toBe(first.requestId);
  } finally { await f.unmount(); }
});

test('returning to the same account replays a live send with its original identity and a fresh ticket', async () => {
  const f = await mountSession();
  calls.send.mockRejectedValueOnce(new Error('The reply was lost')).mockResolvedValue({ op: 'acknowledged' });
  try {
    const first = await f.session.ensureTaskHarnessSession(request, true);
    await expect(f.session.submitTaskHarnessText('Work', [], 'Work', first)).rejects.toThrow('reply was lost');
    f.options.userId = 'account-b';
    await f.render();
    f.options.userId = 'account-a';
    await f.render();
    await expect(f.session.submitTaskHarnessText('Work', [], 'Work', first)).rejects.toMatchObject({ name: 'cancelled' });
    expect(calls.send).toHaveBeenCalledTimes(1);
    expect(f.options.setActiveTaskConversationId).not.toHaveBeenCalled();

    const retry = await f.session.ensureTaskHarnessSession(request, true);
    await expect(f.session.submitTaskHarnessText('Work', [], 'Work', retry)).resolves.toBeUndefined();
    expect(calls.send).toHaveBeenCalledTimes(2);
    expect(calls.send.mock.calls[1]?.[6]).toEqual(calls.send.mock.calls[0]?.[6]);
    expect(calls.create).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});
