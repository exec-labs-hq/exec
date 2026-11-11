//! A voice call no longer needs a chat, and a project can remember its voice agent.
//!
//! `realtime_sessions.conversation_id` becomes optional because a call that starts from the
//! Tasks destination has no conversation until the first request creates one. Existing rows keep
//! their conversation. The table is rebuilt because SQLite cannot drop NOT NULL in place.
pub(in crate::store) const SQL: &str = r#"
CREATE TABLE realtime_sessions_v75(
  id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES conversations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  voice TEXT NOT NULL,
  predecessor_id TEXT REFERENCES realtime_sessions(id),
  surface TEXT NOT NULL DEFAULT 'console' CHECK(surface IN ('console', 'ambient')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT
);
INSERT INTO realtime_sessions_v75(
  id, conversation_id, user_id, provider, model, voice, predecessor_id, surface,
  started_at, ended_at, end_reason
) SELECT
  id, conversation_id, user_id, provider, model, voice, predecessor_id, surface,
  started_at, ended_at, end_reason
FROM realtime_sessions;
DROP TABLE realtime_sessions;
ALTER TABLE realtime_sessions_v75 RENAME TO realtime_sessions;
CREATE INDEX realtime_sessions_conversation_idx
  ON realtime_sessions(conversation_id, started_at);

CREATE TABLE repository_voice_agent(
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  harness_id TEXT NOT NULL CHECK(length(harness_id) BETWEEN 1 AND 64),
  model_id TEXT CHECK(model_id IS NULL OR length(model_id) BETWEEN 1 AND 200),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(repository_id, user_id)
);
"#;
