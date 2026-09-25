import { afterEach, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';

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
  await expect(api.notificationsReconcile('goals', [])).resolves.toBeUndefined();
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native Notifications API preserves commands, cursor nullability, and condition payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../api.js');
  const open = {
    kind: 'goals.run.blocked',
    subjectId: 'goal_1',
    subjectKind: 'goal',
    groupKey: 'goal:goal_1',
    projectId: null,
    reasonCode: null,
    params: { label: 'Desktop UI' },
    itemCount: 1,
    occurredAtMs: 25,
  };

  await api.notificationList({ kind: 'all' });
  await api.notificationList(
    { kind: 'source', source: 'goals' },
    { occurredAtMs: 24, id: 'notification_1' },
  );
  await api.notificationSummary();
  await api.notificationsMarkRead();
  await api.notificationsMarkRead(['notification_1']);
  await api.notificationDismiss('notification_1');
  await api.notificationsReconcile('goals', [open]);

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['exec_list_notifications', {
      filter: 'all', source: null, after_occurred_at_ms: null, after_id: null,
    }],
    ['exec_list_notifications', {
      filter: 'source', source: 'goals', after_occurred_at_ms: 24, after_id: 'notification_1',
    }],
    ['exec_notification_summary'],
    ['exec_mark_notifications_read', { ids: [] }],
    ['exec_mark_notifications_read', { ids: ['notification_1'] }],
    ['exec_dismiss_notification', { id: 'notification_1' }],
    ['exec_reconcile_notifications', { source: 'goals', open: [open] }],
  ]);
});

test('notification state treats native changes as typed invalidations', () => {
  const source = readFileSync(
    'ui/features/notifications/runtime/useNotifications.tsx',
    'utf8',
  );

  expect(source).toContain("from '../api.js'");
  expect(source).toContain("from '../../../platform/tauri/events.js'");
  expect(source).toContain("on('exec://notifications-changed'");
  expect(source).not.toContain('@tauri-apps/api/event');
});
