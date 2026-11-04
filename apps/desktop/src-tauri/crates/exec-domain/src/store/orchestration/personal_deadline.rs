//! A personal dependency wait starts its capacity deadline when prerequisites end.
use rusqlite::{params, Connection};

use crate::orchestration::delegation_policy::QUEUE_DEADLINE_MS;
use crate::store::db_error;

/// Pending dependencies are excluded by the snapshot's candidate query. Once
/// they settle, use their immutable attempt endings rather than charging the
/// time spent waiting for a person's answer against the capacity deadline.
/// Project and legacy Task queues keep their original enqueue-time deadline.
pub(super) fn deadline_at_ms(
    connection: &Connection,
    run_id: &str,
    parent_id: &str,
    depends_on_json: &str,
    enqueued_at_ms: i64,
) -> Result<i64, String> {
    let baseline: i64 = connection
        .query_row(
            "SELECT CASE WHEN EXISTS(
               SELECT 1 FROM runs AS run
               JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
               JOIN conversations AS chat ON chat.id=run.parent_conversation_id
                 AND chat.thread_id=thread.id AND chat.user_id=run.user_id
               WHERE run.id=?1 AND run.trigger='chat' AND run.repository_id IS NULL
                 AND thread.kind='task' AND thread.repository_id IS NULL
                 AND chat.purpose='personal'
             ) THEN MAX(?4, COALESCE((
               SELECT MAX(COALESCE(attempt.ended_at_ms, sibling.updated_at_ms))
               FROM json_each(?3) AS dependency
               JOIN orchestration_workers AS sibling ON sibling.parent_worker_id=?2
                 AND sibling.run_id=?1 AND sibling.name=dependency.value
               LEFT JOIN orchestration_worker_attempts AS attempt
                 ON attempt.worker_id=sibling.id AND attempt.generation=sibling.current_generation
               WHERE sibling.state IN ('completed','failed','stopped')
             ), ?4)) ELSE ?4 END",
            params![run_id, parent_id, depends_on_json, enqueued_at_ms],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    Ok(baseline.saturating_add(QUEUE_DEADLINE_MS))
}
