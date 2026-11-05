//! The personal-task notification producer.
//!
//! Facts come straight from durable worker state, read and written in one
//! transaction: an open question, a failed attempt, a finished result. Nothing
//! is inferred from progress. The chat's title and the question or summary are
//! read bounded here and cleaned when the display is saved (`personal_display`),
//! so a row can say what it is about. Personal notices live in the local
//! partition, like a person's own Loop notices, because a personal chat belongs
//! to the person and not to a workspace.
//!
//! A question alert is keyed on the question and a failure alert on the worker
//! generation, so an answer, an expiry, a stop and a retry each end the alert
//! simply by the condition no longer being listed. A read that fails returns
//! before anything is written, so unknown is never resolved.

use rusqlite::{Connection, TransactionBehavior};

use super::super::{db_error, Store};
use super::personal_display::{clean, task_title, BODY_MAX, TITLE_MAX};
use super::reconciliation::reconcile_within;
use super::NotificationWrite;

const SOURCE: &str = "personal";
/// Past this many open alerts the read fails: a partial list must never reach
/// a reconcile that resolves what it does not mention.
const ALERT_CAP: i64 = 200;
/// Events are never resolved, so a bounded recent window is safe.
const READY_CAP: i64 = 100;
const READY_WINDOW_MS: i64 = 48 * 60 * 60 * 1000;

/// Delegated workers' current attempts inside active personal chats.
const JOINS: &str = "
FROM orchestration_workers worker
JOIN orchestration_worker_attempts attempt
  ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation
JOIN runs run ON run.id=worker.run_id
JOIN conversations chat ON chat.id=run.parent_conversation_id
  AND chat.user_id=run.user_id AND chat.thread_id=run.thread_id
JOIN threads thread ON thread.id=run.thread_id AND thread.user_id=run.user_id";
const OWNED: &str = "
WHERE run.user_id=?1 AND worker.parent_worker_id IS NOT NULL
  AND run.repository_id IS NULL AND run.loop_id IS NULL
  AND chat.purpose='personal' AND chat.deleted_at IS NULL AND chat.archived_at IS NULL
  AND thread.kind='task' AND thread.repository_id IS NULL AND thread.branch=''
  AND thread.loop_id IS NULL AND thread.state='active' AND thread.deleted_at IS NULL";

fn statement(
    kind: &str,
    key: String,
    subject: (&str, String),
    chat: String,
    detail: serde_json::Value,
    at: i64,
) -> NotificationWrite {
    let mut params = serde_json::json!({ "chatId": chat });
    if let (Some(target), Some(extra)) = (params.as_object_mut(), detail.as_object()) {
        target.extend(extra.clone());
    }
    NotificationWrite {
        kind: kind.into(),
        dedupe_key: format!("{kind}:{key}"),
        subject_kind: subject.0.into(),
        subject_id: subject.1,
        group_key: Some(format!("personal:{chat}")),
        project_id: None,
        reason_code: None,
        params: params.to_string(),
        item_count: 1,
        occurred_at_ms: at,
    }
}

/// The row's task name from cleaned candidates, so a name that cleans to
/// nothing falls through to the next one.
fn title_of(chat: &str, work: &str) -> String {
    task_title(&clean(chat, TITLE_MAX), &clean(work, TITLE_MAX))
}

fn query(
    connection: &Connection,
    sql: String,
    values: &[&dyn rusqlite::ToSql],
    build: impl Fn(&rusqlite::Row<'_>) -> rusqlite::Result<NotificationWrite>,
) -> Result<Vec<NotificationWrite>, String> {
    connection
        .prepare(&sql)
        .map_err(db_error)?
        .query_map(values, build)
        .map_err(db_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_error)
}

/// Every personal condition that is true now, from one connection.
fn conditions(
    connection: &Connection,
    user_id: &str,
    now_ms: i64,
) -> Result<Vec<NotificationWrite>, String> {
    // An open question is waiting on the person while its worker still runs.
    // Answered, expired, stopped and replaced questions all carry resolved_at_ms.
    let mut open = query(
        connection,
        format!(
            "SELECT thread.id,worker.id,question.message_id,question.created_at_ms,
                    substr(chat.title,1,200),substr(worker.title,1,200),
                    substr(question.text,1,600) {JOINS}
             JOIN orchestration_messages question ON question.run_id=worker.run_id
               AND question.from_worker_id=worker.id AND question.from_generation=worker.current_generation
             {OWNED} AND question.kind='question' AND question.from_kind='agent'
               AND question.resolved_at_ms IS NULL AND attempt.state='running' AND worker.state='active'
             ORDER BY question.run_seq LIMIT ?2"
        ),
        &[&user_id, &(ALERT_CAP + 1)],
        |row| {
            let (chat, worker, question): (String, String, String) =
                (row.get(0)?, row.get(1)?, row.get(2)?);
            let title = title_of(&row.get::<_, String>(4)?, &row.get::<_, String>(5)?);
            let text = clean(&row.get::<_, String>(6)?, BODY_MAX);
            Ok(statement(
                "personal.work.needs_answer",
                question.clone(),
                ("decision", question.clone()),
                chat,
                serde_json::json!({
                    "workId": worker, "decisionId": question, "title": title, "question": text,
                }),
                row.get(3)?,
            ))
        },
    )?;
    let failed = query(
        connection,
        format!(
            "SELECT thread.id,worker.id,worker.current_generation,COALESCE(attempt.ended_at_ms,worker.updated_at_ms),
                    substr(chat.title,1,200),substr(worker.title,1,200),
                    attempt.failure_code
             {JOINS} {OWNED} AND attempt.state='failed' AND worker.state='failed'
             ORDER BY worker.id LIMIT ?2"
        ),
        &[&user_id, &(ALERT_CAP + 1)],
        |row| {
            let (chat, worker, generation): (String, String, i64) =
                (row.get(0)?, row.get(1)?, row.get(2)?);
            let title = title_of(&row.get::<_, String>(4)?, &row.get::<_, String>(5)?);
            let code: Option<String> = row.get(6)?;
            Ok(statement(
                "personal.work.failed",
                format!("{worker}:{generation}"),
                ("work", worker.clone()),
                chat,
                serde_json::json!({ "workId": worker, "title": title, "failureCode": code }),
                row.get(3)?,
            ))
        },
    )?;
    open.extend(failed);
    if open.len() as i64 > ALERT_CAP {
        return Err("Too many open personal conditions to reconcile.".to_string());
    }
    let ready_since = now_ms - READY_WINDOW_MS;
    let ready = query(
        connection,
        format!(
            "SELECT thread.id,worker.id,worker.current_generation,result.run_seq,result.created_at_ms,
                    substr(chat.title,1,200),substr(worker.title,1,200),
                    substr(result.text,1,600)
             {JOINS}
             JOIN orchestration_messages result ON result.message_id=(
               SELECT message_id FROM orchestration_messages
               WHERE run_id=worker.run_id AND from_worker_id=worker.id
                 AND from_generation=worker.current_generation AND kind='result'
               ORDER BY run_seq DESC LIMIT 1)
             {OWNED} AND attempt.state='succeeded' AND worker.state='completed'
               AND result.outcome='ok' AND result.result_source='reported'
               AND result.created_at_ms>=?3
             ORDER BY result.created_at_ms DESC,worker.id LIMIT ?2"
        ),
        &[&user_id, &READY_CAP, &ready_since],
        |row| {
            let (chat, worker, generation, revision): (String, String, i64, i64) =
                (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?);
            let result = format!("{worker}:{generation}:{revision}");
            let title = title_of(&row.get::<_, String>(5)?, &row.get::<_, String>(6)?);
            let text = clean(&row.get::<_, String>(7)?, BODY_MAX);
            Ok(statement(
                "personal.work.ready",
                result.clone(),
                ("result", result.clone()),
                chat,
                serde_json::json!({
                    "workId": worker, "resultId": result, "title": title, "summary": text,
                }),
                row.get(4)?,
            ))
        },
    )?;
    open.extend(ready);
    Ok(open)
}

impl Store {
    /// Put what personal tasks need from the person into the inbox.
    ///
    /// One transaction reads the durable state and reconciles it, so the rows
    /// can never describe a moment other than the one that was read. Returns
    /// how many conditions are open.
    pub fn reconcile_personal_notifications(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<usize, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let open = conditions(&transaction, user_id, now_ms)?;
        reconcile_within(&transaction, user_id, "", SOURCE, &open, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(open.len())
    }
}
