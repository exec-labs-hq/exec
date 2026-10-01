-- 0003_sync_queue.sql
CREATE TABLE IF NOT EXISTS sync_queue(
  id TEXT PRIMARY KEY,
  work_kind TEXT NOT NULL,
  source_id TEXT REFERENCES sources(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  not_before INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_expiry INTEGER,
  completed_units INTEGER,
  total_units INTEGER,
  diagnostic_code TEXT,
  payload_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_queue_active_reconcile
  ON sync_queue(source_id)
  WHERE work_kind = 'reconcile_source' AND status IN ('queued', 'leased', 'running', 'retry_wait');

CREATE INDEX IF NOT EXISTS idx_sync_queue_schedule
  ON sync_queue(status, not_before, priority DESC, created_at ASC);
