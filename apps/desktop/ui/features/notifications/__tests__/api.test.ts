import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves empty notification snapshots and write acknowledgements', async () => {
  const api = await import('../api.js');

  await expect(api.notificationList({ kind: 'all' })).resolves.toEqual([]);
  await expect(api.notificationSummary()).resolves.toEqual({ unread: 0, openBySource: {} });
  await expect(api.notificationsMarkRead()).resolves.toBeUndefined();
  await expect(api.notificationDismiss('notification_1')).resolves.toBeUndefined();
  await expect(api.notificationsReconcile('loops', [])).resolves.toBeUndefined();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native Notifications API preserves commands, cursor nullability, and condition payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api.js');
  const open = {
    kind: 'loops.run.blocked',
    subjectId: 'loop_1',
    subjectKind: 'loop',
    groupKey: 'loop:loop_1',
    projectId: null,
    reasonCode: null,
    params: { label: 'Desktop UI' },
    itemCount: 1,
    occurredAtMs: 25,
  };

  await api.notificationList({ kind: 'all' });
  await api.notificationList(
    { kind: 'source', source: 'loops' },
    { occurredAtMs: 24, id: 'notification_1' },
  );
  await api.notificationSummary();
  await api.notificationsMarkRead();
  await api.notificationsMarkRead(['notification_1']);
  await api.notificationDismiss('notification_1');
  await api.notificationsReconcile('loops', [open]);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['exec_list_notifications', {
      filter: 'all', source: null, after_occurred_at_ms: null, after_id: null,
    }],
    ['exec_list_notifications', {
      filter: 'source', source: 'loops', after_occurred_at_ms: 24, after_id: 'notification_1',
    }],
    ['exec_notification_summary'],
    ['exec_mark_notifications_read', { ids: [] }],
    ['exec_mark_notifications_read', { ids: ['notification_1'] }],
    ['exec_dismiss_notification', { id: 'notification_1' }],
    ['exec_reconcile_notifications', { source: 'loops', open: [open] }],
  ]);
});

test('the target parser accepts personal targets and rejects malformed ones', async () => {
  const api = await import('../api.js');
  const resolve = (value: unknown) => { mocks.invokeFinite.mockResolvedValueOnce(value); return api.resolveNotificationTarget('id'); };
  const chat = { kind: 'personal_chat', chatId: 'c', conversationId: 'v' };
  await expect(resolve({ ...chat, workId: 'w', resultId: 'r' })).resolves.toEqual({ ...chat, workId: 'w', resultId: 'r' });
  await expect(resolve(chat)).resolves.toEqual(chat);
  await expect(resolve({ kind: 'personal_index', notice: null })).resolves.toEqual({ kind: 'personal_index', notice: null });
  await expect(resolve({ ...chat, chatId: '' })).rejects.toThrow();
  await expect(resolve({ ...chat, workId: 4 })).rejects.toThrow();
  await expect(resolve({ kind: 'personal_chat' })).rejects.toThrow();
  // The conversation is what the Tasks list opens, so a chat without one cannot be opened.
  await expect(resolve({ kind: 'personal_chat', chatId: 'c' })).rejects.toThrow();
});
