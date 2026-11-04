import { beforeEach, expect, test, vi } from 'vitest';
import { deferred, makeReady, mountSession, request, snapshot } from './personal-session-fixture.js';

const calls = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), open: vi.fn(), command: vi.fn() }));
vi.mock('../../../platform/tauri/harness/sessions.js', () => ({
  createHarnessSession: calls.create, invokeHarnessCommand: calls.command, sendHarnessText: calls.send,
}));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({ openHarnessConversation: calls.open }));

beforeEach(() => {
  vi.resetAllMocks();
  calls.create.mockImplementation(async (_scope, _harness, _model, _plan, options) => makeReady(options.requestId));
  calls.send.mockResolvedValue({ op: 'acknowledged' });
  calls.open.mockImplementation(async (id: string) => snapshot(id));
});

for (const stage of ['create', 'send', 'open', 'command', 'refresh'] as const) {
  test.each(['navigation', 'account', 'intent', 'unmount'] as const)(`${stage} completion after %s cannot change the current surface`, async departure => {
    const f = await mountSession();
    const waiting = deferred<unknown>();
    if (stage === 'create') calls.create.mockReturnValue(waiting.promise);
    const ready = stage === 'create' ? makeReady() : await f.session.ensureTaskHarnessSession('scope', request, false);
    if (stage === 'send') calls.send.mockReturnValue(waiting.promise);
    if (stage === 'open') calls.open.mockReturnValue(waiting.promise);
    if (stage === 'command') calls.command.mockReturnValue(waiting.promise);
    if (stage === 'refresh') f.options.refreshTasks.mockImplementation(async () => { await waiting.promise; });
    const work = stage === 'create'
      ? f.session.ensureTaskHarnessSession('scope', request, false)
      : stage === 'command'
        ? f.session.invokeTaskHarnessCommand(ready.binding.sessionId, 'command', '/command', null)
        : f.session.submitTaskHarnessText('Work', [], 'Work', ready);
    const outcome = work.then(() => null, error => error as unknown);
    await Promise.resolve(); await Promise.resolve();
    if (departure === 'unmount') await f.unmount();
    else if (departure === 'intent') f.supersede();
    else {
      if (departure === 'account') f.options.userId = 'account-b';
      else f.options.navigationKey = 'settings';
      await f.render();
    }
    const id = calls.create.mock.calls[0]?.[4]?.requestId as string;
    waiting.resolve(stage === 'create' ? makeReady(id) : stage === 'open' ? snapshot(id) : { op: 'acknowledged' });
    try {
      expect(await outcome).toMatchObject({ name: 'cancelled' });
      expect(f.options.setActiveTaskConversationId).not.toHaveBeenCalled();
      expect(f.options.setRestoredConversationSnapshots).not.toHaveBeenCalled();
      expect(f.options.setRouteDirect).not.toHaveBeenCalled();
      expect(f.options.setTaskWorkspaceError).not.toHaveBeenCalled();
      if (stage !== 'refresh') expect(f.options.refreshTasks).not.toHaveBeenCalled();
      if (stage === 'create') { expect(f.cache.current).toEqual({}); expect(f.pending.current).toBeNull(); }
    } finally { if (departure !== 'unmount') await f.unmount(); }
  });
}

test('navigation during the Swarm apply gap cannot send to the old prepared personal chat', async () => {
  const f = await mountSession();
  try {
    const ready = await f.session.ensureTaskHarnessSession('scope', request, false);
    f.supersede();
    await expect(f.session.submitTaskHarnessText('Work', [], 'Work', ready)).rejects.toMatchObject({ name: 'cancelled' });
    expect(calls.send).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});


test('the accepted activation may change its own route after guarded hydration', async () => {
  const f = await mountSession();
  try {
    const ready = await f.session.ensureTaskHarnessSession('scope', request, false);
    f.options.setRouteDirect.mockImplementation(() => {
      f.options.navigationKey = 'live';
      void f.render();
    });
    await expect(f.session.submitTaskHarnessText('Work', [], 'Work', ready)).resolves.toBeUndefined();
    expect(f.options.setRestoredConversationSnapshots).toHaveBeenCalledOnce();
    expect(f.options.setActiveTaskConversationId).toHaveBeenCalledWith(ready.binding.sessionId);
    expect(f.pending.current).toBeNull();
    expect(f.options.setTaskWorkspaceError).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});


test('a later preparation of the same cached ready cannot renew an older submission ticket', async () => {
  const f = await mountSession();
  try {
    const oldPrepared = await f.session.ensureTaskHarnessSession('scope', request, false);
    // The first composer is suspended in applySwarm; a later explicit choice prepares this chat again.
    f.supersede();
    const newPrepared = await f.session.ensureTaskHarnessSession('scope', request, false);
    expect(newPrepared.binding.sessionId).toBe(oldPrepared.binding.sessionId);
    expect(calls.create).toHaveBeenCalledTimes(1);
    await expect(f.session.submitTaskHarnessText('Old intent', [], 'Old intent', oldPrepared)).rejects.toMatchObject({ name: 'cancelled' });
    expect(calls.send).not.toHaveBeenCalled();
    await expect(f.session.submitTaskHarnessText('New intent', [], 'New intent', newPrepared)).resolves.toBeUndefined();
    expect(calls.send).toHaveBeenCalledTimes(1);
    expect(calls.send.mock.calls[0]?.[1]).toBe('New intent');
  } finally { await f.unmount(); }
});
