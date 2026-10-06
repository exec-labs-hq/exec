//! V64: durable agent session starts and per-conversation capabilities.
//!
//! `agent_start_requests` is the queue and the state machine of a session
//! start, so a crash is repaired by reading it. A capability proves which
//! conversation is calling a tool, so a path can never authorize a report.

pub(in crate::store) const SQL: &str = r#"
CREATE TABLE agent_start_requests(
  idempotency_key      TEXT PRIMARY KEY CHECK(length(idempotency_key) BETWEEN 1 AND 128),
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id        TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  spec_json            TEXT NOT NULL CHECK(length(spec_json) <= 40960),
  spec_sha256          TEXT NOT NULL CHECK(length(spec_sha256) = 64),
  thread_id            TEXT NOT NULL,
  conversation_id      TEXT NOT NULL,
  worktree_path        TEXT,
  branch_name          TEXT,
  base_sha             TEXT,
  state                TEXT NOT NULL CHECK(state IN (
    'accepted','workspace_reserved','workspace_ready','session_spawning',
    'session_created','prompt_sending','prompted','failed'
  )),
  reason_code          TEXT,
  reason_detail        TEXT CHECK(reason_detail IS NULL OR length(reason_detail) <= 2048),
  lease_epoch          INTEGER NOT NULL DEFAULT 0,
  lease_expires_at_ms  INTEGER,
  deadline_at_ms       INTEGER NOT NULL,
  stop_requested_at_ms INTEGER,
  closed_at_ms         INTEGER,
  tags                 TEXT NOT NULL CHECK(length(tags) <= 1024),
  created_at_ms        INTEGER NOT NULL,
  updated_at_ms        INTEGER NOT NULL
) STRICT;
CREATE INDEX agent_start_requests_open ON agent_start_requests(state, lease_expires_at_ms)
  WHERE state NOT IN ('prompted','failed')
     OR (stop_requested_at_ms IS NOT NULL AND closed_at_ms IS NULL);
CREATE INDEX agent_start_requests_user_idx ON agent_start_requests(user_id, state);

CREATE TABLE mcp_conversation_capabilities(
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  token_sha256    TEXT NOT NULL UNIQUE CHECK(length(token_sha256) = 64),
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id       TEXT NOT NULL,
  run_id          TEXT REFERENCES runs(id) ON DELETE CASCADE,
  issued_at_ms    INTEGER NOT NULL,
  expires_at_ms   INTEGER NOT NULL,
  revoked_at_ms   INTEGER
) STRICT;
CREATE INDEX mcp_conversation_capabilities_run_idx
  ON mcp_conversation_capabilities(run_id) WHERE run_id IS NOT NULL;
"#;
