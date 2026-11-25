/** Aggregate bytes held in the local, repository-scoped storage. */
export interface StorageUsage {
  totalBytes: number;
}

export const BACKUP_INTERVAL_OPTIONS = [30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 360] as const;

export interface BackupPreferences {
  enabled: boolean;
  interval_days: (typeof BACKUP_INTERVAL_OPTIONS)[number];
}
