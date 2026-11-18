-- Trajectory search without a second copy of every message (RFC-B3).
--
-- The standalone `trajectory_fts` stores each event's text again beside the index. This adds an
-- external-content index over `trajectory_events` instead, keyed by an explicit integer so the key
-- survives `VACUUM INTO` backups and restores, which renumber the implicit rowid of a table whose
-- primary key is text.
--
-- This migration only creates empty objects. Nothing is copied here, so it is instant on any size
-- of database. Triggers, the resumable backfill and the cutover that drops `trajectory_fts` are
-- driven at runtime by `db::trajectory_search`, and only when the optimization is switched on.

CREATE TABLE trajectory_search_map(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE REFERENCES trajectory_events(id) ON DELETE CASCADE
);

CREATE VIEW trajectory_search_source AS
  SELECT m.seq AS seq,
         COALESCE(e.tool_name, e.event_kind) AS title,
         COALESCE(e.content_redacted, '') AS content_text
  FROM trajectory_search_map m
  JOIN trajectory_events e ON e.id = m.event_id;

CREATE VIRTUAL TABLE trajectory_search USING fts5(
  title,
  content_text,
  content = 'trajectory_search_source',
  content_rowid = 'seq',
  tokenize = 'unicode61'
);

CREATE TABLE trajectory_search_state(
  id INTEGER PRIMARY KEY CHECK(id = 1),
  phase TEXT NOT NULL CHECK(phase IN ('off', 'building', 'ready', 'cutover')),
  cursor_id TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

INSERT INTO trajectory_search_state(id, phase, cursor_id, updated_at) VALUES(1, 'off', '', 0);
