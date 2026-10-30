//! Durable send-rate events, independent of coalesced or retained inbox messages.

pub(in crate::store) const SQL: &str = r#"
CREATE TABLE orchestration_send_events(
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  from_path TEXT NOT NULL,
  to_worker_id TEXT NOT NULL REFERENCES orchestration_workers(id) ON DELETE CASCADE,
  interrupt INTEGER NOT NULL CHECK(interrupt IN (0,1)),
  created_at_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX orchestration_send_events_window_idx
  ON orchestration_send_events(run_id, created_at_ms);
-- Count messages accepted before this migration until their rolling window expires.
INSERT INTO orchestration_send_events(run_id, from_path, to_worker_id, interrupt, created_at_ms)
SELECT run_id, from_path, to_worker_id, interrupt, created_at_ms
FROM orchestration_messages
WHERE from_kind = 'agent' AND created_at_ms > CAST(strftime('%s','now') AS INTEGER) * 1000 - 60000;
"#;
