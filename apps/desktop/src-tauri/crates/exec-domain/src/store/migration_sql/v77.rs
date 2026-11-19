//! Personal conversation appearance and indexed, bounded destination lookup.
pub(in crate::store) const SQL: &str = r#"
ALTER TABLE conversations ADD COLUMN bot_appearance TEXT
  CHECK (bot_appearance IS NULL OR
    (purpose IS 'personal' AND length(bot_appearance) BETWEEN 1 AND 32));

CREATE INDEX conversations_personal_title_idx
  ON conversations(user_id, title COLLATE NOCASE, updated_at DESC, id DESC)
  WHERE purpose = 'personal' AND deleted_at IS NULL AND archived_at IS NULL;

CREATE INDEX conversations_personal_recent_idx
  ON conversations(user_id, updated_at DESC, id DESC)
  WHERE purpose = 'personal' AND deleted_at IS NULL AND archived_at IS NULL;
"#;
