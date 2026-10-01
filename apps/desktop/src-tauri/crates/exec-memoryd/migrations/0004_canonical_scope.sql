-- 0004_canonical_scope.sql
CREATE TABLE IF NOT EXISTS memory_scope_aliases (
  legacy_scope_id TEXT PRIMARY KEY,
  canonical_scope_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS memory_scope_aliases_canonical_idx ON memory_scope_aliases(canonical_scope_id);
