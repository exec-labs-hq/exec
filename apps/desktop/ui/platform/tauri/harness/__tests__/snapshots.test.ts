import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview keeps unavailable snapshot and content reads unavailable', async () => {
  const api = await import('../snapshots.js');

  await expect(api.getHarnessConversationSnapshot('conversation_1')).rejects.toThrow(
    'Coding agents are unavailable in the browser preview.',
  );
  await expect(api.getHarnessConversationPageBefore('conversation_1', null)).rejects.toThrow(
    'Coding agents are unavailable in the browser preview.',
  );
  await expect(api.getHarnessItemContentBlocks('item_1', 0)).rejects.toThrow(
    'Saved content is unavailable in the browser preview.',
  );
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native tail reads send a concrete before cursor while other cursor and limit payloads are preserved', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../snapshots.js');

  await api.getHarnessConversationSnapshot('conversation_1');
  await api.getHarnessConversationSnapshot('conversation_1', 12);
  await api.getHarnessConversationPageBefore('conversation_1', null);
  await api.getHarnessConversationPageBefore('conversation_1', 9, 75);
  await api.getHarnessItemContentBlocks('item_1', 4);
  await api.getHarnessItemContentBlocks('item_1', 4, 12);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['harness_conversation_snapshot', { conversation_id: 'conversation_1' }],
    ['harness_conversation_snapshot', { conversation_id: 'conversation_1', after_sequence: 12 }],
    ['harness_conversation_snapshot', {
      conversation_id: 'conversation_1', before_sequence: Number.MAX_SAFE_INTEGER, limit: 200,
    }],
    ['harness_conversation_snapshot', {
      conversation_id: 'conversation_1', before_sequence: 9, limit: 75,
    }],
    ['harness_item_content_blocks', { item_id: 'item_1', after_ordinal: 4, limit: 64 }],
    ['harness_item_content_blocks', { item_id: 'item_1', after_ordinal: 4, limit: 12 }],
  ]);
});
