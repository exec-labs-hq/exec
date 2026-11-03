//! Explicit project navigation is independent of chat and worker activity.
pub(in crate::store) const SQL: &str = r#"
CREATE TABLE repository_user_navigation(
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  last_user_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  selected_at_ms INTEGER NOT NULL CHECK(selected_at_ms >= 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  PRIMARY KEY(user_id, repository_id)
) STRICT;
CREATE TRIGGER repository_user_navigation_insert_scope
BEFORE INSERT ON repository_user_navigation
WHEN NOT EXISTS(
  SELECT 1 FROM threads AS thread JOIN repositories AS repository
    ON repository.id=thread.repository_id AND repository.user_id=thread.user_id
  WHERE thread.id=NEW.last_user_thread_id AND thread.repository_id=NEW.repository_id
    AND thread.user_id=NEW.user_id AND thread.kind='repository'
    AND thread.state='active' AND thread.deleted_at IS NULL
    AND repository.deleted_at IS NULL
)
BEGIN SELECT RAISE(ABORT,'Project workspace is unavailable.'); END;
CREATE TRIGGER repository_user_navigation_update_scope
BEFORE UPDATE ON repository_user_navigation
WHEN NOT EXISTS(
  SELECT 1 FROM threads AS thread JOIN repositories AS repository
    ON repository.id=thread.repository_id AND repository.user_id=thread.user_id
  WHERE thread.id=NEW.last_user_thread_id AND thread.repository_id=NEW.repository_id
    AND thread.user_id=NEW.user_id AND thread.kind='repository'
    AND thread.state='active' AND thread.deleted_at IS NULL
    AND repository.deleted_at IS NULL
)
BEGIN SELECT RAISE(ABORT,'Project workspace is unavailable.'); END;
"#;
