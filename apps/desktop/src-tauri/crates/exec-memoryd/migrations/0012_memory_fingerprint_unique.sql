-- 0012_memory_fingerprint_unique.sql
-- One live memory per fingerprint per scope. The Rust backfill fills fingerprints and
-- resolves duplicates as it goes, so this index never blocks it.
CREATE UNIQUE INDEX IF NOT EXISTS memories_fingerprint_scope_uq
  ON memories(scope_kind, COALESCE(scope_id, ''), fingerprint)
  WHERE status IN ('active','archived') AND fingerprint IS NOT NULL;
