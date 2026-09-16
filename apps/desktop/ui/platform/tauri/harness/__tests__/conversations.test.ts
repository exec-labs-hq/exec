import { afterEach, expect, test, vi } from 'vitest';
import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview keeps the bounded conversation fixture, cursor, and unavailable states', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(3_600_000);
  const api = await import('../conversations.js');

  await expect(api.listHarnessConversationPage('thread_1', null, 2)).resolves.toEqual({
    items: [
      expect.objectContaining({
        conversationId: 'mock-conversation-0',
        title: 'Fix request admission',
        activity: 'working',
        isActive: true,
        updatedAt: 3_600,
      }),
      expect.objectContaining({ conversationId: 'mock-conversation-1', title: 'Voice isolation review' }),
    ],
    nextCursor: 'v1:2:mock',
  });
  await expect(api.listHarnessConversationPage('thread_1', 'v1:119:mock')).resolves.toMatchObject({
    items: [expect.objectContaining({ conversationId: 'mock-conversation-119' })],
    nextCursor: null,
  });
  await expect(api.listCurrentHarnessConversations('thread_1')).resolves.toEqual([
    expect.objectContaining({ conversationId: 'mock-conversation-0', isActive: true }),
  ]);
  await expect(api.renameHarnessConversation('conversation_1', 'Renamed')).resolves.toBeUndefined();
  await expect(api.openHarnessConversation('conversation_1')).rejects.toThrow(
    'Saved conversations are unavailable in the browser preview.',
  );
  await expect(api.restoreHarnessConversation('thread_1')).resolves.toBeNull();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native conversation calls preserve page bounds, wire fields, and restore unwrapping', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const page = { items: [], nextCursor: null };
  const snapshot = {} as HarnessConversationSnapshot;
  mocks.invokeFinite
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce({ conversation: snapshot });
  const api = await import('../conversations.js');

  await expect(api.listHarnessConversationPage('thread_1', null)).resolves.toBe(page);
  await expect(api.renameHarnessConversation('conversation_1', 'Renamed')).resolves.toBeUndefined();
  await expect(api.listCurrentHarnessConversations('thread_1')).resolves.toEqual([]);
  await expect(api.openHarnessConversation('conversation_1')).resolves.toBe(snapshot);
  await expect(api.restoreHarnessConversation('thread_1')).resolves.toBe(snapshot);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['harness_thread_conversation_page', { thread_id: 'thread_1', cursor: null, limit: 50 }],
    ['harness_conversation_rename', { conversation_id: 'conversation_1', title: 'Renamed' }],
    ['harness_thread_current_conversations', { thread_id: 'thread_1' }],
    ['harness_conversation_open', { conversation_id: 'conversation_1' }],
    ['harness_thread_restore', { thread_id: 'thread_1' }],
  ]);
});
