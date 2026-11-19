import { beforeEach, expect, test, vi } from 'vitest';
import { makeReady, mountSession, request, snapshot } from './personal-session-fixture.js';

const calls = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), open: vi.fn() }));
vi.mock('../../../platform/tauri/harness/sessions.js', () => ({
  createHarnessSession: calls.create, invokeHarnessCommand: vi.fn(), sendHarnessText: calls.send,
}));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({ openHarnessConversation: calls.open }));

beforeEach(() => {
  vi.resetAllMocks();
  calls.create.mockImplementation(async (_scope, _harness, _model, _plan, options) => makeReady(options.requestId));
  calls.open.mockImplementation(async (id: string) => snapshot(id));
});

test('a personal create retry retains its identity and reuses its private scope', async () => {
  const f = await mountSession();
  calls.create.mockRejectedValueOnce(new Error('Response lost'));
  try {
    await expect(f.session.ensureTaskHarnessSession('legacy-scope', request, false)).rejects.toThrow('Response lost');
    const ready = await f.session.ensureTaskHarnessSession('legacy-scope', request, false);
    expect(calls.create.mock.calls[0]?.[4]).toEqual({ purpose: 'personal', requestId: expect.any(String) });
    expect(calls.create.mock.calls[1]?.[4]).toEqual(calls.create.mock.calls[0]?.[4]);
    await expect(f.session.ensureTaskHarnessSession('legacy-scope', request, false)).resolves.toMatchObject(ready);
    expect(calls.create).toHaveBeenCalledTimes(2);
    expect(f.pending.current?.binding.threadId).toBe('personal-thread');
  } finally { await f.unmount(); }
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
    const ready = await f.session.ensureTaskHarnessSession('scope', request, false);
    await expect(f.session.submitTaskHarnessText('Do work', [{ text: 'a' }], 'Display', ready, 'high')).rejects.toThrow('reply lost');
    const retry = await f.session.ensureTaskHarnessSession('scope', request, false);
    await expect(f.session.submitTaskHarnessText('Do work', [{ text: 'a' }], 'Display', retry, 'high')).resolves.toBeUndefined();
    expect(executions).toBe(1);
    expect(calls.send.mock.calls[0]?.[6]).toEqual({ requestId: expect.any(String), expectedHarnessId: 'pi',
      expectedModelId: null, expectedBindingGeneration: 1 });
    expect(calls.send.mock.calls[1]?.[6]).toEqual(calls.send.mock.calls[0]?.[6]);
    expect(f.options.setRouteDirect).toHaveBeenCalledWith('live');
  } finally { await f.unmount(); }
});

test.each(['text', 'display', 'pasted', 'order', 'effort'])('an ambiguous %s change refuses a new execution', async (field) => {
  const f = await mountSession();
  calls.send.mockRejectedValue(new Error('Response lost'));
  try {
    const ready = await f.session.ensureTaskHarnessSession('scope', request, false);
    const pasted = [{ text: 'a' }, { text: 'b' }];
    await expect(f.session.submitTaskHarnessText('Original', pasted, 'Display', ready, 'high')).rejects.toThrow('Response lost');
    await expect(f.session.submitTaskHarnessText(
      field === 'text' ? 'Changed' : 'Original',
      field === 'pasted' ? [{ text: 'changed' }] : field === 'order' ? [...pasted].reverse() : pasted,
      field === 'display' ? 'Changed' : 'Display', ready, field === 'effort' ? 'low' : 'high',
    )).rejects.toMatchObject({ code: 'send_request_conflict', retryable: false });
    expect(calls.send).toHaveBeenCalledTimes(1);
  } finally { await f.unmount(); }
});

test.each(['pending', 'failed'])('%s native dispatch opens saved chat with recovery and preserves rejection', async () => {
  const f = await mountSession();
  const unconfirmed = { code: 'send_delivery_unconfirmed', message: 'Saved', retryable: true };
  calls.send.mockRejectedValueOnce(new Error('Response lost')).mockRejectedValueOnce(unconfirmed);
  try {
    const ready = await f.session.ensureTaskHarnessSession('scope', request, false);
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
    const ready = await f.session.ensureTaskHarnessSession('scope', request, false);
    await f.session.submitTaskHarnessText('Hello', [], 'Hello', ready);
    await f.session.submitTaskHarnessText('Hello', [], 'Hello', ready);
    const first = calls.send.mock.calls[0]?.[6] as { requestId: string };
    const second = calls.send.mock.calls[1]?.[6] as { requestId: string };
    expect(first).toEqual({ requestId: expect.any(String), expectedHarnessId: 'pi', expectedModelId: null, expectedBindingGeneration: 1 });
    expect(second.requestId).not.toBe(first.requestId);
  } finally { await f.unmount(); }
});


test('returning to the same account replays its uncertain first send with the original identity', async () => {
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
    const initial = await f.session.ensureTaskHarnessSession('scope', request, false);
    await expect(f.session.submitTaskHarnessText('Work', [], 'Work', initial)).rejects.toThrow('reply lost');
    f.options.userId = 'account-b';
    await f.render();
    expect(f.options.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(f.options.setTaskWorkspaceError).not.toHaveBeenCalled();
    f.options.userId = 'account-a';
    await f.render();
    const retry = await f.session.ensureTaskHarnessSession('scope', request, false);
    expect(retry.binding.sessionId).toBe(initial.binding.sessionId);
    expect(calls.create).toHaveBeenCalledTimes(1);
    await expect(f.session.submitTaskHarnessText('Work', [], 'Work', retry)).resolves.toBeUndefined();
    expect(calls.send.mock.calls[1]?.[6]).toEqual(calls.send.mock.calls[0]?.[6]);
    expect(executions).toBe(1);
  } finally { await f.unmount(); }
});


test('after uncertain Home delivery opens owned history, a new live message can continue without changing Home retry identity', async () => {
  const f = await mountSession();
  const unconfirmed = { code: 'send_delivery_unconfirmed', message: 'Saved', retryable: true };
  calls.send.mockRejectedValueOnce(new Error('Response lost'))
    .mockRejectedValueOnce(unconfirmed).mockResolvedValue({ op: 'acknowledged' });
  try {
    const initial = await f.session.ensureTaskHarnessSession('scope', request, false);
    await expect(f.session.submitTaskHarnessText('Original work', [], 'Original work', initial)).rejects.toThrow('Response lost');
    await expect(f.session.submitTaskHarnessText('Original work', [], 'Original work', initial)).rejects.toMatchObject(unconfirmed);
    expect(f.options.setActiveTaskConversationId).toHaveBeenCalledWith(initial.binding.sessionId);
    expect(calls.open).toHaveBeenCalledWith(initial.binding.sessionId);
    f.options.activeTaskConversationId = initial.binding.sessionId;
    f.options.activeTaskReady = initial;
    f.options.navigationKey = 'live';
    await f.render();
    const live = await f.session.ensureTaskHarnessSession('personal-thread', { ...request, conversationId: initial.binding.sessionId }, true);
    await expect(f.session.submitTaskHarnessText('New deliberate instruction', [], 'New deliberate instruction', live)).resolves.toBeUndefined();
    expect(calls.send).toHaveBeenCalledTimes(3);
    const originalIdentity = calls.send.mock.calls[0]?.[6];
    expect(calls.send.mock.calls[1]?.[6]).toEqual(originalIdentity);
    expect(calls.send.mock.calls[2]?.[6]).not.toEqual(originalIdentity);
    // Returning to the retained Home draft still reconciles its original operation.
    f.options.navigationKey = 'home';
    await f.render();
    const homeRetry = await f.session.ensureTaskHarnessSession('scope', request, false);
    expect(homeRetry.binding.sessionId).toBe(initial.binding.sessionId);
    await f.session.submitTaskHarnessText('Original work', [], 'Original work', homeRetry);
    expect(calls.send.mock.calls[3]?.[6]).toEqual(originalIdentity);
    expect(calls.create).toHaveBeenCalledTimes(1);
  } finally { await f.unmount(); }
});


test('a same-body live retry still reconciles the original uncertain Home operation', async () => {
  const f = await mountSession();
  const unconfirmed = { code: 'send_delivery_unconfirmed', message: 'Saved', retryable: true };
  calls.send.mockRejectedValueOnce(new Error('Response lost')).mockRejectedValue(unconfirmed);
  try {
    const initial = await f.session.ensureTaskHarnessSession('scope', request, false);
    await expect(f.session.submitTaskHarnessText('Original', [], 'Original', initial)).rejects.toThrow();
    await expect(f.session.submitTaskHarnessText('Original', [], 'Original', initial)).rejects.toMatchObject(unconfirmed);
    f.options.activeTaskConversationId = initial.binding.sessionId;
    f.options.activeTaskReady = initial;
    f.options.navigationKey = 'live';
    await f.render();
    const live = await f.session.ensureTaskHarnessSession('personal-thread', { ...request, conversationId: initial.binding.sessionId }, true);
    await expect(f.session.submitTaskHarnessText('Original', [], 'Original', live)).rejects.toMatchObject(unconfirmed);
    expect(calls.send).toHaveBeenCalledTimes(3);
    expect(calls.send.mock.calls[2]?.[6]).toEqual(calls.send.mock.calls[0]?.[6]);
  } finally { await f.unmount(); }
});
