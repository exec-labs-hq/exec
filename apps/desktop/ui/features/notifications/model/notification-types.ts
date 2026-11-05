/**
 * The inbox, as the interface understands it.
 *
 * The native layer stores kinds, ids, counts, and a saved `display` snapshot of
 * the sentences a person reads. This module turns a stored row into what a
 * surface renders. `CATALOG` describes each kind's producer label, tone, action,
 * and the fallback sentence for a row that has no saved snapshot. An unknown
 * kind degrades to something honest instead of showing its own name, and
 * nothing internal can reach somebody's inbox.
 *
 * Adding a producer is an entry in `CATALOG` - not a change to the bell, Home,
 * the page, the counts, or the badge.
 */
import type { StatusDotVariant } from '@astryxdesign/core/StatusDot';
import type { Notification, NotificationSummary } from './contracts.js';

/** Legacy facade for notification protocol DTOs used by inbox presentation. */
export type {
  InboxFilter,
  Notification,
  NotificationSeverity,
  NotificationShape,
  NotificationSummary,
} from './contracts.js';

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
  /** The subject's own name. */
  label?: string;
  loopId?: string;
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
  'loops.run.missed': {sourceLabel: 'Loops', tone: 'warning', headline: () => 'Missed scheduled times', action: () => ({label: 'Open Loop', route: 'loops'})},
  'loops.engine.unhealthy': {sourceLabel: 'Loops', tone: 'error', headline: () => 'Exec could not check Loops. Restart Exec to try again.', action: () => ({label: 'Open Loops', route: 'loops'})},
  'loops.run.blocked': {
    sourceLabel: 'Loops',
    tone: 'warning',
    headline: (notification) => reasonText(notification.reasonCode) ?? 'Needs a look',
    action: () => ({
      label: 'Open run',
      route: 'loops',
    }),
  },
  'loops.run.failed': {
    sourceLabel: 'Loops',
    tone: 'error',
    headline: (notification) =>
      reasonText(notification.reasonCode) ?? 'Run stopped with an error',
    action: () => ({
      label: 'Open run',
      route: 'loops',
    }),
  },
  'loops.run.time_limit': {
    sourceLabel: 'Loops',
    tone: 'warning',
    headline: () => 'Reached its time limit',
    action: () => ({
      label: 'Open run',
      route: 'loops',
    }),
  },
  'loops.run.ready': {
    sourceLabel: 'Loops',
    tone: 'success',
    headline: () => 'Finished - report ready',
    action: () => ({
      label: 'Open run',
      route: 'loops',
    }),
  },
  'personal.work.needs_answer': {sourceLabel: 'Tasks', tone: 'warning', headline: () => 'A task needs your answer', action: () => ({label: 'Open chat', route: 'home'})},
  'personal.work.failed': {sourceLabel: 'Tasks', tone: 'error', headline: () => 'Some work did not finish', action: () => ({label: 'Open chat', route: 'home'})},
  'personal.work.ready': {sourceLabel: 'Tasks', tone: 'success', headline: () => 'Work finished', action: () => ({label: 'Open chat', route: 'home'})},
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

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** The saved snapshot of what a person reads, written by the native layer. */
function savedDisplay(params: NotificationParams): Record<string, unknown> | null {
  const { display } = params;
  return display && typeof display === 'object' ? (display as Record<string, unknown>) : null;
}

function titleOf(params: NotificationParams): string {
  const display = savedDisplay(params);
  const title =
    text(display?.inboxTitle) ??
    text(display?.title) ??
    text(params.title) ??
    text(params.loopName) ??
    text(params.label);
  return title?.trim() || 'Exec';
}

function headlineOf(
  notification: Notification,
  params: NotificationParams,
  presentation: KindPresentation | undefined,
): string {
  const saved = text(savedDisplay(params)?.inboxBody);
  if (saved !== undefined) return saved;
  const issue = text(params.issue);
  if (issue !== undefined) return [issue, text(params.next)].filter(Boolean).join(' ');
  return presentation?.headline(notification, params) ?? 'Something needs a look';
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
  const presentation = Object.prototype.hasOwnProperty.call(CATALOG, notification.kind)
    ? CATALOG[notification.kind]
    : undefined;
  const resolved = notification.resolvedAtMs !== null;
  return {
    id: notification.id,
    title: titleOf(params),
    headline: headlineOf(notification, params, presentation),
    sourceLabel: text(savedDisplay(params)?.label) ?? presentation?.sourceLabel ?? notification.source,
    tone: resolved ? 'neutral' : (presentation?.tone ?? 'accent'),
    action: presentation?.action?.(notification, params) ?? null,
    unread: notification.readAtMs === null && !resolved,
    resolved,
    needsAction: notification.shape === 'alert' && notification.severity === 'action' && !resolved,
    occurredAtMs: notification.occurredAtMs,
    projectId: notification.projectId,
    source: notification.source,
  };
}

/**
 * How many conditions are open for a producer and the producers beneath it.
 *
 * `loops` includes `loops.engine`, matching how the native store filters a
 * source, so a tab's count and its rows always agree.
 */
export function openCount(summary: NotificationSummary, source: string): number {
  return Object.entries(summary.openBySource).reduce(
    (total, [name, count]) => (name === source || name.startsWith(`${source}.`) ? total + count : total),
    0,
  );
}

/**
 * `memory` → `Memory`. The producer id is never shown raw.
 */
export function sourceTitle(source: string): string {
  if (source === 'loops.engine') return 'Loop engine';
  if (source === 'personal') return 'Tasks';
  return source.charAt(0).toUpperCase() + source.slice(1);
}

function reasonText(reason: string | null): string | null {
  switch (reason) {
    case 'failed': return 'Run stopped with an error';
    case 'time_limit_exceeded': return 'Reached its time limit';
    case 'stopped': return 'Stopped before it finished';
    default: return null;
  }
}

/** The badge's text. A number people can read at a glance, or nothing. */
export function badgeLabel(unread: number): string | null {
  if (unread <= 0) return null;
  return unread > 9 ? '9+' : String(unread);
}

/**
 * Relative, and short: an inbox is scanned, not read.
 *
 * Whole units only, rounded down, so "2h ago" never describes 1h 31m.
 */
export function shortAgo(atMs: number, nowMs: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((nowMs - atMs) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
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
