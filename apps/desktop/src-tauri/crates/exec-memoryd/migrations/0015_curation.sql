-- Durable state for the bounded, resumable memory-curation lane.
ALTER TABLE trajectories ADD COLUMN scan_points INTEGER;
ALTER TABLE trajectories ADD COLUMN last_event_at INTEGER;
ALTER TABLE trajectories ADD COLUMN completed_hint_at INTEGER;
ALTER TABLE trajectories ADD COLUMN judged_event_count INTEGER;
ALTER TABLE trajectories ADD COLUMN judged_fingerprint TEXT;
ALTER TABLE trajectories ADD COLUMN judgement_json TEXT;
ALTER TABLE trajectories ADD COLUMN judged_at INTEGER;

ALTER TABLE trajectory_events ADD COLUMN story_role TEXT;
ALTER TABLE trajectory_events ADD COLUMN story_role_source TEXT
  CHECK(story_role_source IN ('code', 'jev'));

ALTER TABLE memory_candidates ADD COLUMN source_trajectory_id TEXT
  REFERENCES trajectories(id);
ALTER TABLE memory_candidates ADD COLUMN scores_json TEXT;
ALTER TABLE memory_candidates ADD COLUMN relation TEXT
  CHECK(relation IN ('new', 'adds_detail', 'replaces', 'possible_duplicate'));
ALTER TABLE memory_candidates ADD COLUMN target_memory_id TEXT
  REFERENCES memories(id);
ALTER TABLE memory_candidates ADD COLUMN writer_harness_id TEXT;

CREATE INDEX IF NOT EXISTS trajectories_scan_idx
  ON trajectories(judged_at, ended_at);

UPDATE memory_candidates
  SET origin = 'legacy'
  WHERE origin IN ('mcp', 'ui', 'deterministic_rule');

ALTER TABLE sync_queue ADD COLUMN subject_id TEXT;
ALTER TABLE sync_queue ADD COLUMN chat_fingerprint TEXT;
ALTER TABLE sync_queue ADD COLUMN stage TEXT;
ALTER TABLE sync_queue ADD COLUMN blocked_reason TEXT;
ALTER TABLE sync_queue ADD COLUMN last_error_at INTEGER;
ALTER TABLE sync_queue ADD COLUMN result_json TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_queue_active_curate
  ON sync_queue(subject_id)
  WHERE work_kind = 'curate_trajectory'
    AND status IN ('queued', 'leased', 'running', 'blocked');

CREATE TABLE IF NOT EXISTS curation_checkpoints(
  job_id TEXT PRIMARY KEY REFERENCES sync_queue(id) ON DELETE CASCADE,
  chat_fingerprint TEXT NOT NULL,
  stage TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
