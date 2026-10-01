-- 0011_memory_v2.sql
-- Free-form labels, a line-based body, fingerprints, archive, and a per-memory history.
ALTER TABLE memories ADD COLUMN labels TEXT NOT NULL DEFAULT '';
ALTER TABLE memories ADD COLUMN applies_when TEXT;
ALTER TABLE memories ADD COLUMN refs_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE memories ADD COLUMN fingerprint TEXT;
ALTER TABLE memories ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE memories ADD COLUMN confirmed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memories ADD COLUMN archived_at INTEGER;
ALTER TABLE memories ADD COLUMN superseded_by TEXT REFERENCES memories(id);

-- Old kinds become labels, hyphenated.
UPDATE memories SET labels = CASE kind
  WHEN 'projectfact'  THEN 'project-fact' WHEN 'project_fact' THEN 'project-fact'
  WHEN 'failurefix'   THEN 'failure-fix'  WHEN 'failure_fix'  THEN 'failure-fix'
  ELSE kind END;

-- Normalize the scope spelling so the uniqueness rule sees one value.
UPDATE memories SET scope_kind = 'user_global' WHERE scope_kind = 'userglobal';
UPDATE memory_candidates SET scope_kind = 'user_global' WHERE scope_kind = 'userglobal';

ALTER TABLE memory_candidates ADD COLUMN labels TEXT NOT NULL DEFAULT '';
ALTER TABLE memory_candidates ADD COLUMN applies_when TEXT;
ALTER TABLE memory_candidates ADD COLUMN refs_json TEXT NOT NULL DEFAULT '[]';
UPDATE memory_candidates SET labels = CASE kind
  WHEN 'projectfact'  THEN 'project-fact' WHEN 'project_fact' THEN 'project-fact'
  WHEN 'failurefix'   THEN 'failure-fix'  WHEN 'failure_fix'  THEN 'failure-fix'
  ELSE kind END;

CREATE TABLE IF NOT EXISTS memory_events(
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN
    ('created','extended','confirmed','edited','replaced','archived','restored','blocked_attempt')),
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('agent','user')),
  actor_harness_id TEXT,
  via TEXT NOT NULL CHECK(via IN ('mcp','ui','scan_review')),
  detail_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_events_memory_idx ON memory_events(memory_id, created_at);

-- Every existing memory came through approval.
INSERT INTO memory_events(id, memory_id, action, actor_kind, via, created_at)
  SELECT 'evt_' || id, id, 'created', 'user', 'scan_review', created_at FROM memories;

-- The kind enum is gone. Its value now lives in labels.
ALTER TABLE memories DROP COLUMN kind;
ALTER TABLE memory_candidates DROP COLUMN kind;
