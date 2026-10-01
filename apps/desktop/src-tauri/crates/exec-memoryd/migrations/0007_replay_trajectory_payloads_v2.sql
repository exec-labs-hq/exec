-- Reparse historical transcripts after tool-call classification changed.
-- A replay must clear cursors before it is queued, otherwise an upgraded source
-- resumes at EOF and cannot replace the old logical-event revisions.
DELETE FROM source_cursors;

INSERT OR IGNORE INTO sync_queue (
  id, work_kind, source_id, reason, priority, status, attempt_count,
  max_attempts, not_before, completed_units, total_units, diagnostic_code,
  payload_ref, created_at, updated_at
)
SELECT
  'payload-replay-v2-' || s.id,
  'reconcile_source',
  s.id,
  'trajectory_payload_replay_v2',
  100,
  'queued',
  0,
  3,
  0,
  0,
  NULL,
  NULL,
  NULL,
  unixepoch(),
  unixepoch()
FROM sources s
WHERE s.enabled = 1
  AND NOT EXISTS (
    SELECT 1
    FROM sync_queue q
    WHERE q.source_id = s.id
      AND q.work_kind = 'reconcile_source'
      AND q.status IN ('queued', 'leased', 'running', 'retry_wait')
  );
