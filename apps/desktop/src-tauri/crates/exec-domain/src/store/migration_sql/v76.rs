//! The voice answers "what am I working on" from the newest chats, so they need a direct path.
//!
//! The index is derived data: dropping it changes speed, never an answer. It matches the filter the
//! voice digest uses (not deleted, not archived), so SQLite walks it newest first and stops at the limit.
pub(in crate::store) const SQL: &str = r#"
CREATE INDEX IF NOT EXISTS conversations_user_recent_idx
  ON conversations(user_id, updated_at DESC, id DESC)
  WHERE deleted_at IS NULL AND archived_at IS NULL;
"#;
