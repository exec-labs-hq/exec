//! A stored message as the Console reads it: plain text, no ids it cannot use.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use super::message_rows::MessageRow;
use crate::orchestration::message::{MessageKind, SenderKind};
use crate::store::db_error;

/// A message as the Console shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleMessage {
    pub message_id: String,
    pub run_id: String,
    pub run_seq: i64,
    pub from_kind: &'static str,
    pub from_worker_id: Option<String>,
    pub from_path: String,
    pub to_worker_id: String,
    pub to_path: String,
    pub relation: &'static str,
    pub kind: &'static str,
    pub authority: &'static str,
    pub re_message_id: Option<String>,
    pub interrupt: bool,
    pub outcome: Option<&'static str>,
    pub metrics: Option<Value>,
    pub text: String,
    pub artifacts: Value,
    pub event: Option<&'static str>,
    pub about_worker_id: Option<String>,
    pub result_source: Option<&'static str>,
    pub resolved_at_ms: Option<i64>,
    pub resolution: Option<&'static str>,
    pub created_at_ms: i64,
    pub delivered_at_ms: Option<i64>,
    /// What a question is waiting at. Present only on a question.
    pub prompt_kind: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleMessagesPage {
    pub messages: Vec<ConsoleMessage>,
    pub has_more: bool,
}

pub(super) fn console_message(
    connection: &Connection,
    row: MessageRow,
    delivered_at_ms: Option<i64>,
) -> Result<ConsoleMessage, String> {
    let prompt_kind = (row.kind == MessageKind::Question)
        .then(|| prompt_kind(connection, &row))
        .transpose()?;
    Ok(ConsoleMessage {
        message_id: row.message_id,
        run_id: row.run_id,
        run_seq: row.run_seq,
        from_kind: row.from_kind.as_str(),
        from_worker_id: row.from_worker_id,
        from_path: row.from_path,
        to_worker_id: row.to_worker_id,
        to_path: row.to_path,
        relation: row.relation.as_str(),
        kind: row.kind.as_str(),
        authority: row.authority.as_str(),
        re_message_id: row.re_message_id,
        interrupt: row.interrupt,
        outcome: row.outcome.map(|v| v.as_str()),
        metrics: row
            .metrics_json
            .as_deref()
            .and_then(|text| serde_json::from_str(text).ok()),
        text: row.text,
        artifacts: serde_json::from_str(&row.artifacts_json).unwrap_or(Value::Array(Vec::new())),
        event: row.event.map(|v| v.as_str()),
        about_worker_id: row.about_worker_id,
        result_source: row.result_source.map(|v| v.as_str()),
        resolved_at_ms: row.resolved_at_ms,
        resolution: row.resolution.map(|v| v.as_str()),
        created_at_ms: row.created_at_ms,
        delivered_at_ms,
        prompt_kind,
    })
}

/// A question an agent asks is a composer question. One Exec raises on a
/// terminal agent's behalf is whatever the terminal was last seen waiting at.
fn prompt_kind(connection: &Connection, row: &MessageRow) -> Result<&'static str, String> {
    if row.from_kind != SenderKind::System {
        return Ok("composer");
    }
    let code: Option<String> = connection
        .query_row(
            "SELECT reason_code FROM orchestration_worker_observations
             WHERE worker_id = ?1 ORDER BY generation DESC, sequence DESC LIMIT 1",
            params![row.about_worker_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)?
        .flatten();
    Ok(match code.as_deref() {
        Some("composer") => "composer",
        Some("permission") => "permission",
        _ => "unknown",
    })
}
