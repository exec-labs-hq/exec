import type {
  InboxFilter,
  Notification,
  NotificationSummary,
  OpenCondition,
} from './model/contracts.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';
import { parseNotificationTarget, type NotificationTarget } from './model/target.js';

export type { NotificationTarget } from './model/target.js';

/** Rows per page. Mirrors `PAGE_LIMIT` in the native store: a full page means there may be more. */
export const PAGE_SIZE = 50;

/** One page of the inbox. The cursor is both halves or neither. */
export const notificationList = (
  filter: InboxFilter,
  after?: { occurredAtMs: number; id: string },
): Promise<Notification[]> =>
  isBrowserPreview
    ? Promise.resolve([])
    : invokeFinite('exec_list_notifications', {
        filter: filter.kind,
        source: filter.kind === 'source' ? filter.source : null,
        after_occurred_at_ms: after?.occurredAtMs ?? null,
        after_id: after?.id ?? null,
      });

/** The badge and the per-source rail counts, in one round trip. */
export const notificationSummary = (): Promise<NotificationSummary> =>
  isBrowserPreview
    ? Promise.resolve({ unread: 0, openBySource: {} })
    : invokeFinite('exec_notification_summary');

/** Mark rows read. No ids means everything, which is what opening the inbox does. */
export const notificationsMarkRead = (ids: string[] = []): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('exec_mark_notifications_read', { ids });

export const notificationDismiss = (id: string): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('exec_dismiss_notification', { id });

/**
 * State every condition currently open for one source.
 *
 * Call this only after a successful source read. An empty list closes rows;
 * reconciling after a failed read would clear alerts on a transient failure.
 */
export const notificationsReconcile = (
  source: string,
  open: OpenCondition[],
): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('exec_reconcile_notifications', { source, open });

/** Resolve a notification to the place it opens, under the current account. */
export async function resolveNotificationTarget(notificationId: string): Promise<NotificationTarget> {
  const value = await invokeFinite<unknown>('exec_resolve_notification_target', {
    notification_id: notificationId,
  });
  return parseNotificationTarget(value);
}
