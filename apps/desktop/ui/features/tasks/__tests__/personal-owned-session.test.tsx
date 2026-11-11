import { beforeEach, expect, test, vi } from 'vitest';
import { deferred, makeReady, mountSession, snapshot } from './personal-session-fixture.js';

const calls = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), open: vi.fn(), command: vi.fn() }));
vi.mock('../../../platform/tauri/harness/sessions.js', () => ({
  createHarnessSession: calls.create, invokeHarnessCommand: calls.command, sendHarnessText: calls.send,
}));
vi.mock('../../../platform/tauri/harness/conversations.js', () => ({ openHarnessConversation: calls.open }));
beforeEach(() => { vi.resetAllMocks(); calls.open.mockImplementation(async (id: string) => snapshot(id)); });

test('an owned follow-up prepares its exact personal chat while another chat is selected', async () => {
  const f = await mountSession();
  try {
    f.options.activeTaskConversationId = 'visible-chat';
    f.options.resumeManagedConversation.mockResolvedValue(makeReady('lesson-owner'));
    await f.render();
    const ready = await f.session.ensureOwnedTaskHarnessSession('lesson-owner');
    expect(ready.binding.sessionId).toBe('lesson-owner');
    expect(calls.open).toHaveBeenCalledWith('lesson-owner');
    expect(f.options.resumeManagedConversation).toHaveBeenCalledWith('lesson-owner');
    expect(f.options.setActiveTaskConversationId).not.toHaveBeenCalled();
    expect(calls.create).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});

test('archived lesson owners cannot admit follow-ups', async () => {
  const f = await mountSession();
  try {
    calls.open.mockResolvedValue({ ...snapshot('archived-owner'), readOnly: true });
    await expect(f.session.ensureOwnedTaskHarnessSession('archived-owner')).rejects.toThrow('archived');
    expect(f.options.resumeManagedConversation).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});

test('account changes during owner lookup cannot resume a previous account chat', async () => {
  const f = await mountSession();
  const waiting = deferred<ReturnType<typeof snapshot>>();
  try {
    calls.open.mockReturnValue(waiting.promise);
    const result = f.session.ensureOwnedTaskHarnessSession('lesson-owner').catch(error => error);
    f.options.userId = 'account-b';
    await f.render();
    waiting.resolve(snapshot('lesson-owner'));
    expect(await result).toMatchObject({ name: 'cancelled' });
    expect(f.options.resumeManagedConversation).not.toHaveBeenCalled();
  } finally { await f.unmount(); }
});
