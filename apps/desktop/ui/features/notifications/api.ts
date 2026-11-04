import type {
  InboxFilter,
  Notification,
  NotificationSummary,
  OpenCondition,
} from './model/contracts.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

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

export type NotificationTarget =
  | {kind: 'loop_run'; loopId: string; runId: string}
  | {kind: 'loop'; loopId: string}
  | {kind: 'loops_index'; notice: string | null}
  | {kind: 'personal_chat'; chatId: string; workId?: string; decisionId?: string; resultId?: string}
  | {kind: 'personal_index'; notice: string | null};
const optionalId = (value: unknown): string | undefined | null => value === undefined ? undefined : typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : null;
export async function resolveNotificationTarget(notificationId: string): Promise<NotificationTarget> {
  const value = await invokeFinite<unknown>('exec_resolve_notification_target', {notification_id: notificationId});
  if (!value || typeof value !== 'object') throw new Error('Notification target is invalid.');
  const target = value as Record<string, unknown>;
  if (target.kind === 'loop_run' && typeof target.loopId === 'string' && typeof target.runId === 'string') return {kind: target.kind, loopId: target.loopId, runId: target.runId};
  if (target.kind === 'loop' && typeof target.loopId === 'string') return {kind: target.kind, loopId: target.loopId};
  if (target.kind === 'loops_index' && (target.notice === null || typeof target.notice === 'string')) return {kind: target.kind, notice: target.notice};
  if (target.kind === 'personal_index' && (target.notice === null || typeof target.notice === 'string')) return {kind: target.kind, notice: target.notice};
  if (target.kind === 'personal_chat' && typeof target.chatId === 'string' && target.chatId.length > 0) {
    const [workId, decisionId, resultId] = [optionalId(target.workId), optionalId(target.decisionId), optionalId(target.resultId)];
    if (workId !== null && decisionId !== null && resultId !== null) return {kind: target.kind, chatId: target.chatId, ...(workId && {workId}), ...(decisionId && {decisionId}), ...(resultId && {resultId})};
  }
  throw new Error('Notification target is invalid.');
}
