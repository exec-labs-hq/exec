//! Retire the shared Task scope and chats with no bot or project. Keep worker history linked to
//! bots, including archived bots. A thread whose only bot was deleted is retired so boot cleanup
//! can remove its folder.
pub(in crate::store) const SQL: &str = r#"
UPDATE conversations AS chat SET deleted_at = CAST(strftime('%s','now') AS INTEGER)
 WHERE chat.deleted_at IS NULL AND chat.purpose IS NULL
   AND chat.thread_id IN (SELECT id FROM threads WHERE kind = 'task' AND repository_id IS NULL)
   AND NOT EXISTS (
     SELECT 1 FROM orchestration_worker_attempts AS attempt
     JOIN orchestration_workers AS worker ON worker.id = attempt.worker_id
     JOIN runs AS run ON run.id = worker.run_id
     JOIN conversations AS bot ON bot.id = run.parent_conversation_id
       AND bot.thread_id = run.thread_id AND bot.user_id = run.user_id
      WHERE attempt.child_conversation_id = chat.id AND worker.parent_worker_id IS NOT NULL
        AND run.thread_id = chat.thread_id AND run.user_id = chat.user_id
        AND bot.purpose = 'personal' AND bot.deleted_at IS NULL);
UPDATE threads SET deleted_at = CAST(strftime('%s','now') AS INTEGER)
 WHERE kind = 'task' AND repository_id IS NULL AND deleted_at IS NULL
   AND NOT EXISTS (
     SELECT 1 FROM conversations AS bot
      WHERE bot.thread_id = threads.id AND bot.user_id = threads.user_id
        AND bot.purpose = 'personal' AND bot.deleted_at IS NULL);
"#;
