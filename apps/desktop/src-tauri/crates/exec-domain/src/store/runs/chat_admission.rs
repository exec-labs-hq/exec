use rusqlite::{params, OptionalExtension, Transaction};

use super::super::db_error;

pub(crate) const CHAT_RUN_MAX_SECONDS: i64 = 3_600;

/// The standalone Run that tracks one conversation's delegated work.
pub(crate) struct ChatRunAdmission {
    pub(crate) id: String,
}

/// Return the one live chat Run for a parent conversation, creating it when the
/// first worker is admitted. A chat Run belongs to no Loop.
///
/// The caller holds an immediate transaction, so this lookup and insert cannot
/// race another admission. Task threads intentionally have no repository scope
/// and therefore cannot enter the Run-backed path.
pub(crate) fn ensure_chat_run(
    transaction: &Transaction<'_>,
    user_id: &str,
    thread_id: &str,
    parent_conversation_id: &str,
    objective: &str,
    now_ms: i64,
) -> Result<ChatRunAdmission, String> {
    let objective = objective.trim();
    if objective.is_empty() {
        return Err("Run objective is not valid.".to_string());
    }
    let repository_id: Option<String> = transaction
        .query_row(
            "SELECT thread.repository_id
             FROM threads AS thread
             JOIN conversations AS parent
               ON parent.id = ?1
              AND parent.thread_id = thread.id
              AND parent.user_id = thread.user_id
              AND parent.deleted_at IS NULL
             WHERE thread.id = ?2 AND thread.user_id = ?3",
            params![parent_conversation_id, thread_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?
        .flatten();
    let repository_id = repository_id.ok_or_else(|| "That work is unavailable.".to_string())?;

    let existing: Option<String> = transaction
        .query_row(
            "SELECT id FROM runs
             WHERE parent_conversation_id = ?1 AND thread_id = ?2 AND user_id = ?3
               AND phase <> 'settled'",
            params![parent_conversation_id, thread_id, user_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if let Some(id) = existing {
        transaction
            .execute(
                "UPDATE runs SET updated_at_ms = ?2 WHERE id = ?1",
                params![id, now_ms],
            )
            .map_err(db_error)?;
        return Ok(ChatRunAdmission { id });
    }

    let attempt_no: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(attempt_no), 0) + 1 FROM runs
             WHERE parent_conversation_id = ?1 AND user_id = ?2",
            params![parent_conversation_id, user_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    transaction
        .execute(
            "INSERT INTO runs(
               id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,
               parent_conversation_id,phase,brief_snapshot,max_run_seconds,
               report_timestamp_ms,created_at_ms,updated_at_ms
             ) VALUES(?1,?2,'',?3,?4,'chat',?5,?6,'running',?7,?8,?9,?9,?9)",
            params![
                run_id,
                user_id,
                repository_id,
                attempt_no,
                thread_id,
                parent_conversation_id,
                objective,
                CHAT_RUN_MAX_SECONDS,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    Ok(ChatRunAdmission { id: run_id })
}
