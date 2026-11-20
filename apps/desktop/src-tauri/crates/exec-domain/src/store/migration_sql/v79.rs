//! An explicit personal engine change keeps one conversation and its prior-history boundary.
pub(in crate::store) const SQL: &str = r#"
ALTER TABLE conversations ADD COLUMN bot_engine_context_sequence INTEGER
  CHECK (bot_engine_context_sequence IS NULL OR
    (purpose IS 'personal' AND bot_engine_context_sequence >= 0));
"#;
