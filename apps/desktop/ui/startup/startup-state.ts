import type { StartupSnapshot } from '../shared/events.js';

export function formatStartupBytes(bytes: number): string {
  const gibibyte = 1024 ** 3;
  const mebibyte = 1024 ** 2;
  if (bytes >= gibibyte) return `${(bytes / gibibyte).toFixed(1)} GB`;
  return `${Math.max(1, Math.ceil(bytes / mebibyte))} MB`;
}

export function startupDetail(snapshot: StartupSnapshot): string {
  if (snapshot.requiredAdditionalBytes === null) return snapshot.message;
  return `Free at least ${formatStartupBytes(snapshot.requiredAdditionalBytes)} to update your saved conversations. ${snapshot.message}`;
}
