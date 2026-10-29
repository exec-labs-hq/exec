//! Lifecycle facts Exec tells a parent about one of its workers.
//!
//! These come from the system, never from an agent, so they carry an `event`
//! and are never refused for a full inbox. Writing one twice with the same key
//! stores it once.

use rusqlite::Connection;

use super::messages::{insert_message, NewMessage, Sender};
use crate::orchestration::message::{Authority, MessageKind, Relation, SenderKind, SystemEvent};

pub struct Notice<'a> {
    pub run_id: &'a str,
    pub to_worker_id: &'a str,
    pub to_path: &'a str,
    pub about_worker_id: &'a str,
    pub event: SystemEvent,
    pub text: &'a str,
    /// One notice per key: a retried transaction does not repeat it.
    pub key: &'a str,
    pub now_ms: i64,
}

/// Tell `notice.to_worker_id` that something happened to `notice.about_worker_id`.
pub fn post(connection: &Connection, notice: &Notice<'_>) -> Result<(), String> {
    insert_message(
        connection,
        &NewMessage {
            run_id: notice.run_id,
            from: Sender {
                kind: SenderKind::System,
                worker_id: None,
                generation: None,
                path: "system",
            },
            to_worker_id: notice.to_worker_id,
            to_path: notice.to_path,
            relation: Relation::System,
            kind: MessageKind::Status,
            authority: Authority::Advisory,
            re_message_id: None,
            interrupt: false,
            outcome: None,
            metrics_json: None,
            text: notice.text,
            artifacts_json: "[]",
            idempotency_key: notice.key,
            event: Some(notice.event),
            about_worker_id: Some(notice.about_worker_id),
            result_source: None,
            report_id: None,
            now_ms: notice.now_ms,
        },
    )?;
    Ok(())
}
