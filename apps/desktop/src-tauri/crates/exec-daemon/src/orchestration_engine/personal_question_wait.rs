//! Personal questions keep their current attempt alive until answered or explicitly stopped.
use exec_domain::store::Store;

pub(super) fn park(
    store: &Store,
    worker: &str,
    generation: i64,
    now_ms: i64,
) -> Result<bool, String> {
    store
        .lock_connection()?
        .execute(
            "UPDATE orchestration_workers AS worker
             SET turn_phase='waiting',idle_reason=NULL,updated_at_ms=?3
             WHERE worker.id=?1 AND worker.current_generation=?2
               AND worker.parent_worker_id IS NOT NULL AND worker.state='active'
               AND worker.turn_phase<>'settling'
               AND EXISTS (
                 SELECT 1 FROM runs AS run
                 JOIN conversations AS chat ON chat.id=run.parent_conversation_id
                   AND chat.user_id=run.user_id AND chat.thread_id=run.thread_id
                 JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
                 JOIN orchestration_workers AS root ON root.run_id=run.id
                   AND root.parent_worker_id IS NULL AND root.role='orchestrator'
                 WHERE run.id=worker.run_id AND run.repository_id IS NULL
                   AND chat.purpose='personal' AND chat.archived_at IS NULL
                   AND chat.deleted_at IS NULL AND thread.kind='task' AND thread.loop_id IS NULL
                   AND thread.state='active' AND thread.deleted_at IS NULL)
               AND EXISTS (
                 SELECT 1 FROM orchestration_messages AS question
                 WHERE question.run_id=worker.run_id AND question.from_worker_id=worker.id
                   AND question.from_generation=worker.current_generation
                   AND question.to_worker_id=worker.parent_worker_id AND question.kind='question'
                   AND question.resolved_at_ms IS NULL)",
            (worker, generation, now_ms),
        )
        .map(|changed| changed == 1)
        .map_err(|error| error.to_string())
}
