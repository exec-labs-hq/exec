-- Preserve historical orphaned rows rather than widening them to global scope.
-- New writes must have a normalized, nonempty project ID.
CREATE TRIGGER IF NOT EXISTS memories_project_scope_insert
BEFORE INSERT ON memories
WHEN NEW.scope_kind = 'project' AND
  (NULLIF(TRIM(NEW.scope_id), '') IS NULL OR NEW.scope_id != TRIM(NEW.scope_id))
BEGIN
  SELECT RAISE(ABORT, 'project scope_id required');
END;

CREATE TRIGGER IF NOT EXISTS memories_project_scope_update
BEFORE UPDATE OF scope_kind, scope_id ON memories
WHEN NEW.scope_kind = 'project' AND
  (NULLIF(TRIM(NEW.scope_id), '') IS NULL OR NEW.scope_id != TRIM(NEW.scope_id))
BEGIN
  SELECT RAISE(ABORT, 'project scope_id required');
END;

CREATE TRIGGER IF NOT EXISTS candidates_project_scope_insert
BEFORE INSERT ON memory_candidates
WHEN NEW.scope_kind = 'project' AND
  (NULLIF(TRIM(NEW.scope_id), '') IS NULL OR NEW.scope_id != TRIM(NEW.scope_id))
BEGIN
  SELECT RAISE(ABORT, 'project scope_id required');
END;

CREATE TRIGGER IF NOT EXISTS candidates_project_scope_update
BEFORE UPDATE OF scope_kind, scope_id ON memory_candidates
WHEN NEW.scope_kind = 'project' AND
  (NULLIF(TRIM(NEW.scope_id), '') IS NULL OR NEW.scope_id != TRIM(NEW.scope_id))
BEGIN
  SELECT RAISE(ABORT, 'project scope_id required');
END;
