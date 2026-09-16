import type { Repository } from '../../../entities/workspace/model/workspace.js';
import type { RepositorySharingStatus } from '../../../entities/workspace/model/sharing.js';

export interface PendingRepositorySharingChange {
  repository: Repository;
  mode: 'enable' | 'disable';
}

export function formatStorageBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes / 1024;
  let unit: (typeof units)[number] = units[0];
  for (const next of units.slice(1)) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

export function sharingLabel(status: RepositorySharingStatus | undefined): string {
  return status?.mode === 'share_for_improvement' ? 'Sharing enabled' : 'Local only';
}

export function sharingDescription(status: RepositorySharingStatus | undefined): string {
  return status?.mode === 'share_for_improvement'
    ? 'Future eligible interactions may be collected.'
    : 'Conversations and artifacts stay on this device.';
}
