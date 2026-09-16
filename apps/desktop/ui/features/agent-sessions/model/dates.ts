import { AGENT_SESSIONS_COPY } from './copy.js';

/**
 * A compact relative time, matching the Conversations list this replaced.
 *
 * Absolute times are deliberately avoided until a day has passed.
 */
export function updatedLabel(updatedAtSeconds: number, now = Date.now()): string {
  const elapsed = Math.max(0, now - updatedAtSeconds * 1000);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w`;
  return `${Math.floor(days / 365) >= 1 ? `${Math.floor(days / 365)}y` : `${Math.floor(days / 30)}mo`}`;
}

/**
 * The date-group heading a row belongs under.
 *
 * Boundaries are calendar days in local time, not fixed multiples of 24 hours.
 */
export function dateGroupLabel(updatedAtSeconds: number, now = Date.now()): string {
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const day = 86_400_000;
  const timestamp = updatedAtSeconds * 1000;
  if (timestamp >= startOfToday) return AGENT_SESSIONS_COPY.today;
  if (timestamp >= startOfToday - day) return AGENT_SESSIONS_COPY.yesterday;
  if (timestamp >= startOfToday - 6 * day) return AGENT_SESSIONS_COPY.thisWeek;
  if (timestamp >= startOfToday - 13 * day) return AGENT_SESSIONS_COPY.lastWeek;
  if (timestamp >= startOfToday - 29 * day) return AGENT_SESSIONS_COPY.thisMonth;
  return AGENT_SESSIONS_COPY.earlier;
}
