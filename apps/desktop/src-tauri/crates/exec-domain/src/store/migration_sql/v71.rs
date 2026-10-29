//! Positive, account-owned admission for user-configured tools. Legacy chats stay unmarked.
pub(in crate::store) const SQL: &str = r#"
CREATE TABLE user_mcp_conversations(
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
) STRICT;

-- Once automation adopts a chat, deleting its Run can never restore tool authority.
CREATE TRIGGER user_mcp_run_insert AFTER INSERT ON runs WHEN NEW.trigger <> 'chat'
BEGIN
  DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.parent_conversation_id
    OR conversation_id IN(SELECT a.child_conversation_id FROM orchestration_worker_attempts AS a JOIN orchestration_workers AS w ON w.id=a.worker_id WHERE w.run_id=NEW.id);
END;
CREATE TRIGGER user_mcp_run_update AFTER UPDATE OF trigger,parent_conversation_id ON runs WHEN NEW.trigger <> 'chat'
BEGIN
  DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.parent_conversation_id
    OR conversation_id IN(SELECT a.child_conversation_id FROM orchestration_worker_attempts AS a JOIN orchestration_workers AS w ON w.id=a.worker_id WHERE w.run_id=NEW.id);
END;
CREATE TRIGGER user_mcp_attempt_insert AFTER INSERT ON orchestration_worker_attempts
WHEN EXISTS(SELECT 1 FROM orchestration_workers AS w JOIN runs AS r ON r.id=w.run_id
  WHERE w.id=NEW.worker_id AND (w.parent_worker_id IS NOT NULL OR r.trigger<>'chat'))
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.child_conversation_id; END;
CREATE TRIGGER user_mcp_attempt_update AFTER UPDATE OF child_conversation_id,worker_id ON orchestration_worker_attempts
WHEN EXISTS(SELECT 1 FROM orchestration_workers AS w JOIN runs AS r ON r.id=w.run_id
  WHERE w.id=NEW.worker_id AND (w.parent_worker_id IS NOT NULL OR r.trigger<>'chat'))
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.child_conversation_id; END;
CREATE TRIGGER user_mcp_worker_update AFTER UPDATE OF parent_worker_id,run_id ON orchestration_workers
WHEN NEW.parent_worker_id IS NOT NULL OR EXISTS(SELECT 1 FROM runs WHERE id=NEW.run_id AND trigger<>'chat')
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id IN(SELECT child_conversation_id FROM orchestration_worker_attempts WHERE worker_id=NEW.id); END;
CREATE TRIGGER user_mcp_external_insert AFTER INSERT ON mcp_conversation_capabilities WHEN NEW.external_session_id IS NOT NULL
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.conversation_id; END;
CREATE TRIGGER user_mcp_external_update AFTER UPDATE OF external_session_id,conversation_id ON mcp_conversation_capabilities WHEN NEW.external_session_id IS NOT NULL
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.conversation_id; END;
CREATE TRIGGER user_mcp_loop_thread AFTER UPDATE OF loop_id ON threads WHEN NEW.loop_id IS NOT NULL
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id IN(SELECT id FROM conversations WHERE thread_id=NEW.id); END;
CREATE TRIGGER user_mcp_conversation_thread AFTER UPDATE OF thread_id ON conversations
WHEN EXISTS(SELECT 1 FROM threads WHERE id=NEW.thread_id AND loop_id IS NOT NULL)
BEGIN DELETE FROM user_mcp_conversations WHERE conversation_id=NEW.id; END;
"#;
