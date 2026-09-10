/**
 * The inbox, as the interface understands it.
 *
 * The native layer stores kinds, ids, and counts. Every sentence a person reads
 * is built here, in one catalog, for the same reason the Loop reason codes are:
 * copy is not a migration, an unknown kind degrades to something honest instead
 * of showing its own name, and nothing internal can reach somebody's inbox.
 *
 * A kind is described once. Adding a producer is an entry in `CATALOG` - not a
 * change to the bell, Home, the page, the counts, or the badge.
 */
import { reasonText } from '../console/loops/loop-ui.js';
import { loopRoute } from '../console/loops/loops-route.js';
import type { StatusDotVariant } from '@astryxdesign/core/StatusDot';

/** Which shape of thing this is. See the native module documentation. */
export type NotificationShape = 'alert' | 'event';

/** Whether a person has something to do about it. */
export type NotificationSeverity = 'action' | 'info';

export interface Notification {
  id: string;
  shape: NotificationShape;
  /** The producer: `loops`, `plans`, and whatever comes next. */
  source: string;
  kind: string;
  severity: NotificationSeverity;
  subjectKind: string;
  subjectId: string;
  groupKey: string | null;
  projectId: string | null;
  reasonCode: string | null;
  /** Ids, counts, and the subject's own name, as JSON. Never prose. */
  params: string;
  itemCount: number;
  occurredAtMs: number;
  /** Set once the condition stopped holding. Alerts only. */
  resolvedAtMs: number | null;
  readAtMs: number | null;
}

/** The badge, and the per-source rail counts.
 *
 *  Two numbers, deliberately. `unread` clears when somebody looks. `openBySource`
 *  clears when the problem does. One control trying to be both would be a badge
 *  that never reaches zero. */
export interface NotificationSummary {
  unread: number;
  openBySource: Record<string, number>;
}

/** Which slice of the inbox a surface is asking for. */
export type InboxFilter =
  | { kind: 'all' }
  | { kind: 'needs_action' }
  | { kind: 'source'; source: string };

/** What a row offers to do about itself. */
export interface NotificationAction {
  label: string;
  /** A route string the shell already knows how to open. */
  route: string;
}

/** How one kind is presented. */
interface KindPresentation {
  /** The producer's label, for the muted eyebrow beside the project. */
  sourceLabel: string;
  tone: StatusDotVariant;
  /** The one-line state, in words a person can act on. */
  headline: (notification: Notification, params: NotificationParams) => string;
  action?: (notification: Notification, params: NotificationParams) => NotificationAction | null;
}

interface NotificationParams {
  /** The subject's own name: a Loop's name, a plan's title. */
  label?: string;
  loopId?: string;
  planId?: string;
  [key: string]: unknown;
}

function parseParams(notification: Notification): NotificationParams {
  try {
    const parsed: unknown = JSON.parse(notification.params);
    return parsed && typeof parsed === 'object' ? (parsed as NotificationParams) : {};
  } catch {
    // A row is still a row. Losing its detail must not lose the fact.
    return {};
  }
}

const CATALOG: Record<string, KindPresentation> = {
  'loops.run.blocked': {
    sourceLabel: 'Loop',
    tone: 'warning',
    // The Run's own reason code, so the inbox and the Loop page say the same
    // sentence about the same problem.
    headline: (notification) => reasonText(notification.reasonCode) ?? 'Needs a look',
    action: (notification, params) => ({
      label: 'Open Loop',
      route: loopRoute(params.loopId ?? notification.subjectId, 'runs'),
    }),
  },
  'loops.run.failed': {
    sourceLabel: 'Loop',
    tone: 'error',
    headline: (notification) =>
      reasonText(notification.reasonCode) ?? 'This Run could not start',
    action: (notification, params) => ({
      label: 'Open Loop',
      route: loopRoute(params.loopId ?? notification.subjectId, 'runs'),
    }),
  },
  'loops.run.time_limit': {
    sourceLabel: 'Loop',
    tone: 'warning',
    headline: () => 'Reached its time limit',
    action: (notification, params) => ({
      label: 'Open Loop',
      route: loopRoute(params.loopId ?? notification.subjectId, 'runs'),
    }),
  },
  'loops.run.ready': {
    sourceLabel: 'Loop',
    tone: 'success',
    headline: () => 'Finished · report ready',
    action: (notification, params) => ({
      label: 'Read report',
      route: loopRoute(params.loopId ?? notification.subjectId, 'runs'),
    }),
  },
  'plans.blocked': {
    sourceLabel: 'Plan',
    tone: 'warning',
    headline: (notification) => reasonText(notification.reasonCode) ?? 'Blocked',
    action: () => ({ label: 'Open board', route: 'plans' }),
  },
  'plans.review_waiting': {
    sourceLabel: 'Plan',
    tone: 'accent',
    headline: () => 'Waiting on a review',
    action: () => ({ label: 'Open board', route: 'plans' }),
  },
  'plans.task.needs_attention': {
    sourceLabel: 'Plan',
    tone: 'accent',
    headline: (notification) =>
      notification.itemCount === 1
        ? 'One task needs attention before review'
        : `${notification.itemCount} tasks need attention before review`,
    action: () => ({ label: 'Open board', route: 'plans' }),
  },
};

/** Everything a row needs, resolved once so no surface reads `params` itself. */
export interface NotificationView {
  id: string;
  title: string;
  headline: string;
  sourceLabel: string;
  tone: StatusDotVariant;
  action: NotificationAction | null;
  unread: boolean;
  resolved: boolean;
  needsAction: boolean;
  occurredAtMs: number;
  projectId: string | null;
  source: string;
}

/**
 * Present one notification.
 *
 * An unknown kind is a row with an honest state and no action, never a crash
 * and never a code shown to a person: a database written by a newer build has
 * to degrade, not break.
 */
export function notificationView(notification: Notification): NotificationView {
  const params = parseParams(notification);
  const presentation = CATALOG[notification.kind];
  const resolved = notification.resolvedAtMs !== null;
  return {
    id: notification.id,
    title: params.label?.trim() || 'Exec',
    headline: resolved
      ? 'Resolved by itself'
      : (presentation?.headline(notification, params) ?? 'Something needs a look'),
    sourceLabel: presentation?.sourceLabel ?? notification.source,
    tone: resolved ? 'neutral' : (presentation?.tone ?? 'accent'),
    // A resolved alert keeps its row and loses its action: there is nothing
    // left to do about it.
    action: resolved ? null : (presentation?.action?.(notification, params) ?? null),
    unread: notification.readAtMs === null && !resolved,
    resolved,
    needsAction: notification.shape === 'alert' && notification.severity === 'action' && !resolved,
    occurredAtMs: notification.occurredAtMs,
    projectId: notification.projectId,
    source: notification.source,
  };
}

/** Sources present in a page, in a stable order, for the filter row. */
export function sourcesOf(notifications: Notification[]): string[] {
  const seen = new Set(notifications.map((notification) => notification.source));
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** `loops` → `Loops`. The producer id is never shown raw. */
export function sourceTitle(source: string): string {
  return source.charAt(0).toUpperCase() + source.slice(1);
}

/** The badge's text. A number people can read at a glance, or nothing. */
export function badgeLabel(unread: number): string | null {
  if (unread <= 0) return null;
  return unread > 9 ? '9+' : String(unread);
}

/** Relative, and short: an inbox is scanned, not read. */
export function shortAgo(atMs: number, nowMs: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((nowMs - atMs) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days}d ago`;
}

/** Which day band a row belongs to, so the page can group without inventing
 *  dates a person did not ask about. */
export function dayBand(atMs: number, nowMs: number = Date.now()): string {
  const day = 24 * 60 * 60 * 1000;
  const startOfToday = new Date(nowMs).setHours(0, 0, 0, 0);
  if (atMs >= startOfToday) return 'Today';
  if (atMs >= startOfToday - day) return 'Yesterday';
  return 'Earlier';
}
