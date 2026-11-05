//! Where a personal task notice opens.
//!
//! The saved ids are hints, never authority: the chat must still be this
//! person's own personal chat, and every narrower id is kept only when it still
//! belongs to that chat. An archived chat stays readable, and nothing here can
//! start work again. Hidden worker conversations are never a target.

use rusqlite::{params, Connection, OptionalExtension};

use super::target::NotificationTarget;
use crate::store::db_error;

const GONE: &str = "That task is no longer available.";

fn text(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)?
        .as_str()
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .map(str::to_string)
}

fn exists(connection: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> bool {
    connection
        .query_row(sql, args, |row| row.get::<_, bool>(0))
        .unwrap_or(false)
}

pub(super) fn resolve(
    connection: &Connection,
    user_id: &str,
    params_json: &str,
) -> Result<NotificationTarget, String> {
    let saved: serde_json::Value = serde_json::from_str(params_json).unwrap_or_default();
    // The chat's conversation when this person owns the thread, else nothing.
    let owned = |chat: &str| -> Result<Option<String>, String> {
        connection
            .query_row(
                "SELECT chat.id FROM threads thread
                   JOIN conversations chat ON chat.thread_id=thread.id AND chat.user_id=thread.user_id
                   WHERE thread.id=?1 AND thread.user_id=?2 AND thread.kind='task'
                     AND thread.repository_id IS NULL AND thread.branch='' AND thread.loop_id IS NULL
                     AND thread.deleted_at IS NULL AND chat.purpose='personal' AND chat.deleted_at IS NULL
                   ORDER BY chat.created_at LIMIT 1",
                params![chat, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    };
    let Some((chat_id, conversation_id)) = text(&saved, "chatId").and_then(|chat| {
        owned(&chat)
            .ok()
            .flatten()
            .map(|conversation| (chat, conversation))
    }) else {
        return Ok(NotificationTarget::PersonalIndex { notice: Some(GONE) });
    };
    let worker_in_chat = |worker: &str| {
        exists(
            connection,
            "SELECT EXISTS(SELECT 1 FROM orchestration_workers worker
               JOIN runs run ON run.id=worker.run_id
               WHERE worker.id=?1 AND run.thread_id=?2 AND run.user_id=?3)",
            &[&worker, &chat_id, &user_id],
        )
    };
    let work_id = text(&saved, "workId").filter(|worker| worker_in_chat(worker));
    let decision_id = text(&saved, "decisionId").filter(|question| {
        exists(
            connection,
            "SELECT EXISTS(SELECT 1 FROM orchestration_messages question
               JOIN runs run ON run.id=question.run_id
               WHERE question.message_id=?1 AND question.kind='question'
                 AND run.thread_id=?2 AND run.user_id=?3)",
            &[question, &chat_id, &user_id],
        )
    });
    // `worker:generation:revision`. Kept only when it names this chat's worker, its
    // current generation, and the latest result that worker actually reported.
    let result_id = text(&saved, "resultId").filter(|result| {
        let mut parts = result.rsplitn(3, ':');
        let (Some(revision), Some(generation), Some(worker)) = (
            parts.next().and_then(|part| part.parse::<i64>().ok()),
            parts.next().and_then(|part| part.parse::<i64>().ok()),
            parts.next(),
        ) else {
            return false;
        };
        exists(
            connection,
            "SELECT EXISTS(SELECT 1 FROM orchestration_workers worker
               JOIN runs run ON run.id=worker.run_id
               WHERE worker.id=?1 AND worker.current_generation=?2 AND run.thread_id=?3
                 AND run.user_id=?4 AND ?5=(
                   SELECT MAX(run_seq) FROM orchestration_messages
                   WHERE run_id=worker.run_id AND from_worker_id=worker.id
                     AND from_generation=worker.current_generation AND kind='result'))",
            &[&worker, &generation, &chat_id, &user_id, &revision],
        )
    });
    Ok(NotificationTarget::PersonalChat {
        chat_id,
        conversation_id,
        work_id,
        decision_id,
        result_id,
    })
}
