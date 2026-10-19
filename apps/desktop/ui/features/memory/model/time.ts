/**
 * Time normalization utilities for memory and trajectory timestamps.
 * Guarantees timestamps are always treated as epoch milliseconds.
 */

export function normalizeEpochMs(raw: number | null | undefined): number {
  if (raw === null || raw === undefined || Number.isNaN(raw) || raw <= 0) {
    return 0;
  }
  // If timestamp is < 100_000_000_000, it is in epoch seconds and needs conversion to ms
  return raw < 100_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
}

export function formatTimeOnly(timestampMs: number): string {
  const ms = normalizeEpochMs(timestampMs);
  if (ms <= 0) return 'Unknown';
  return new Date(ms).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDuration(startedMs: number, endedMs?: number | null): string | null {
  const start = normalizeEpochMs(startedMs);
  const end = endedMs ? normalizeEpochMs(endedMs) : null;
  if (!end || end <= start) return null;
  const diffSec = Math.floor((end - start) / 1000);
  const min = Math.floor(diffSec / 60);
  if (min === 0) return `${diffSec}s`;
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  const remMin = min % 60;
  if (hours < 24) return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatDateRange(startedMs: number, endedMs?: number | null): string {
  const start = normalizeEpochMs(startedMs);
  if (start <= 0) return 'Unknown time';
  const startDate = new Date(start);
  const startStr = startDate.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
  const startTime = startDate.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  if (!endedMs) return `${startStr}, ${startTime}`;
  const end = normalizeEpochMs(endedMs);
  const endTime = new Date(end).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${startStr}, ${startTime} to ${endTime}`;
}
