//! Stable immutable managed-chat and worktree creation requests.
pub(in crate::store) const SQL: &str = r#"
ALTER TABLE conversations ADD COLUMN creation_request_hash TEXT
  CHECK(creation_request_hash IS NULL OR (length(creation_request_hash)=64
    AND creation_request_hash NOT GLOB '*[^0-9a-f]*'));

CREATE TABLE worktree_creation_requests(
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL CHECK(length(request_id) = 36),
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  thread_id TEXT NOT NULL UNIQUE,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms >= 0),
  PRIMARY KEY(user_id, request_id)
) STRICT;
"#;
