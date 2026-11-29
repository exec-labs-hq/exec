//! Loop per-run sandbox isolation, Run sandbox snapshots, and custom Loop MCP grants.
pub(in crate::store) const SQL: &str = r#"
ALTER TABLE loops ADD COLUMN isolation_mode TEXT NOT NULL DEFAULT 'project_worktree'
  CHECK (isolation_mode IN ('project_worktree', 'sandbox_per_run'));
ALTER TABLE loops ADD COLUMN sandbox_profile TEXT;

ALTER TABLE runs ADD COLUMN isolation_mode TEXT NOT NULL DEFAULT 'project_worktree'
  CHECK (isolation_mode IN ('project_worktree', 'sandbox_per_run'));
ALTER TABLE runs ADD COLUMN sandbox_profile TEXT;
ALTER TABLE runs ADD COLUMN sandbox_image_digest TEXT;
ALTER TABLE runs ADD COLUMN sandbox_container_id TEXT;
ALTER TABLE runs ADD COLUMN sandbox_export_state TEXT
  CHECK (sandbox_export_state IS NULL OR sandbox_export_state IN ('pending', 'exported', 'failed', 'not_applicable'));
ALTER TABLE runs ADD COLUMN sandbox_patch_path TEXT;

CREATE TABLE loop_mcp_grants(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  loop_id TEXT NOT NULL REFERENCES "loops"(id) ON DELETE CASCADE,
  server_id TEXT NOT NULL,
  transport TEXT NOT NULL CHECK (transport IN ('http', 'stdio')),
  endpoint_or_command TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '[]',
  allowed_effects_json TEXT NOT NULL DEFAULT '[]',
  secret_ref TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  revoked_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE(user_id, loop_id, server_id)
) STRICT;
"#;
