-- A person's rating is one correctable choice per memory. Agent ratings stay
-- append-only signals. Rows from before this migration cannot be attributed.
ALTER TABLE memory_feedback ADD COLUMN author TEXT NOT NULL DEFAULT 'unknown'
  CHECK(author IN ('person', 'agent', 'unknown'));
CREATE UNIQUE INDEX IF NOT EXISTS memory_feedback_person_idx
  ON memory_feedback(memory_id) WHERE author = 'person';
