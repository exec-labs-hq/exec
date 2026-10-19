-- A person's Skip and an unrecoverable failure belong to the chat, not to the
-- queue history, which is pruned. New messages clear them (see ingest).
-- A code of idempotency_outcome_unknown additionally protects the chat from
-- running again, because the earlier attempt may already have spent credits.
ALTER TABLE trajectories ADD COLUMN processing_hold TEXT
  CHECK(processing_hold IN ('skipped', 'failed'));
ALTER TABLE trajectories ADD COLUMN processing_hold_code TEXT;
ALTER TABLE trajectories ADD COLUMN processing_hold_at INTEGER;

-- Both polled reads are index-driven: chats with a hold, and chats still
-- waiting for their first judgement.
CREATE INDEX trajectories_hold_idx ON trajectories(processing_hold)
  WHERE processing_hold IS NOT NULL;
CREATE INDEX trajectories_unjudged_idx ON trajectories(project_id)
  WHERE judged_fingerprint IS NULL AND processing_hold IS NULL AND last_event_at IS NOT NULL;

-- Carry over attempts that already ended without a result. A chat's newest
-- attempt decides, and only when it ended after the chat was last judged.
WITH ended AS (
  SELECT subject_id, status, diagnostic_code, blocked_reason, updated_at
  FROM (
    SELECT subject_id, status, diagnostic_code, blocked_reason, updated_at,
           ROW_NUMBER() OVER (PARTITION BY subject_id ORDER BY updated_at DESC, rowid DESC) AS position
    FROM sync_queue WHERE work_kind = 'curate_trajectory' AND subject_id IS NOT NULL)
  WHERE position = 1 AND status IN ('failed', 'cancelled')
)
UPDATE trajectories SET (processing_hold, processing_hold_code, processing_hold_at) = (
  SELECT CASE WHEN e.status = 'cancelled' THEN 'skipped' ELSE 'failed' END,
         CASE WHEN e.diagnostic_code = 'idempotency_outcome_unknown'
                OR e.blocked_reason = 'idempotency_outcome_unknown' THEN 'idempotency_outcome_unknown'
              ELSE COALESCE(e.blocked_reason, e.diagnostic_code) END,
         e.updated_at
  FROM ended e WHERE e.subject_id = trajectories.id)
WHERE id IN (SELECT subject_id FROM ended WHERE updated_at > COALESCE(trajectories.judged_at, 0));
