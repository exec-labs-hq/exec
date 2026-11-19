//! Bot instructions and immutable setup-request identity. Existing bots keep empty instructions.
pub(in crate::store) const SQL: &str = r#"
ALTER TABLE conversations ADD COLUMN bot_description TEXT NOT NULL DEFAULT ''
  CHECK (bot_description = '' OR
    (purpose IS 'personal' AND length(bot_description) <= 4000
      AND length(CAST(bot_description AS BLOB)) <= 16000));
ALTER TABLE conversations ADD COLUMN bot_creation_hash TEXT
  CHECK (bot_creation_hash IS NULL OR
    (purpose IS 'personal' AND length(bot_creation_hash) = 64));
"#;
