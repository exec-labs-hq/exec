//! A stored message and how it is read back.

use rusqlite::types::Type;
use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::orchestration::message::{
    Authority, MessageKind, Outcome, Relation, Resolution, ResultSource, SenderKind, SystemEvent,
};
use crate::store::db_error;

/// A stored message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MessageRow {
    pub message_id: String,
    pub run_id: String,
    pub run_seq: i64,
    pub from_kind: SenderKind,
    pub from_worker_id: Option<String>,
    pub from_generation: Option<i64>,
    pub from_path: String,
    pub to_worker_id: String,
    pub to_path: String,
    pub relation: Relation,
    pub kind: MessageKind,
    pub authority: Authority,
    pub re_message_id: Option<String>,
    pub interrupt: bool,
    pub outcome: Option<Outcome>,
    pub metrics_json: Option<String>,
    pub text: String,
    pub artifacts_json: String,
    pub idempotency_key: String,
    pub event: Option<SystemEvent>,
    pub about_worker_id: Option<String>,
    pub result_source: Option<ResultSource>,
    pub resolved_at_ms: Option<i64>,
    pub resolution: Option<Resolution>,
    pub created_at_ms: i64,
    /// The report that holds this result whole, when it was longer than a message carries.
    pub report_id: Option<String>,
}

pub(super) const COLUMNS: &str = "message_id, run_id, run_seq, from_kind, from_worker_id,
    from_generation, from_path, to_worker_id, to_path, relation, kind, authority, re_message_id,
    interrupt, outcome, metrics_json, text, artifacts_json, idempotency_key, event,
    about_worker_id, result_source, resolved_at_ms, resolution, created_at_ms, report_id";

/// One message by id.
pub fn message_by_id(
    connection: &Connection,
    message_id: &str,
) -> Result<Option<MessageRow>, String> {
    connection
        .query_row(
            &format!("SELECT {COLUMNS} FROM orchestration_messages WHERE message_id = ?1"),
            params![message_id],
            read_message,
        )
        .optional()
        .map_err(db_error)
}

/// Up to `limit` messages addressed to `to_worker_id` after `after_seq`, oldest first.
pub fn messages_after(
    connection: &Connection,
    to_worker_id: &str,
    after_seq: i64,
    limit: i64,
) -> Result<Vec<MessageRow>, String> {
    connection
        .prepare(&format!(
            "SELECT {COLUMNS} FROM orchestration_messages
             WHERE to_worker_id = ?1 AND run_seq > ?2 ORDER BY run_seq LIMIT ?3"
        ))
        .map_err(db_error)?
        .query_map(params![to_worker_id, after_seq, limit], read_message)
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)
}

/// Messages sent from or to anything at or below `path`, after `after_seq`, oldest first.
///
/// The range `[path, path + '0')` holds `path` and every `path/...` beneath it and
/// nothing else, because a name never contains a character between `/` and `0`.
pub fn messages_in_subtree(
    connection: &Connection,
    run_id: &str,
    path: &str,
    after_seq: i64,
    limit: i64,
) -> Result<Vec<MessageRow>, String> {
    connection
        .prepare(&format!(
            "SELECT {COLUMNS} FROM orchestration_messages
             WHERE run_id = ?1 AND run_seq > ?3
               AND ((to_path >= ?2 AND to_path < ?2 || '0') OR (from_path >= ?2 AND from_path < ?2 || '0'))
             ORDER BY run_seq LIMIT ?4"
        ))
        .map_err(db_error)?
        .query_map(params![run_id, path, after_seq, limit], read_message)
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)
}

/// How many messages [`messages_in_subtree`] would still find after `after_seq`.
pub fn count_in_subtree(
    connection: &Connection,
    run_id: &str,
    path: &str,
    after_seq: i64,
) -> Result<i64, String> {
    connection
        .query_row(
            "SELECT COUNT(*) FROM orchestration_messages
             WHERE run_id = ?1 AND run_seq > ?3
               AND ((to_path >= ?2 AND to_path < ?2 || '0') OR (from_path >= ?2 AND from_path < ?2 || '0'))",
            params![run_id, path, after_seq],
            |r| r.get(0),
        )
        .map_err(db_error)
}

fn unknown_value(index: usize, text: &str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(
        index,
        Type::Text,
        format!("unknown ledger value '{text}'").into(),
    )
}

/// A text column that must hold the text of exactly one variant.
fn variant<T>(row: &Row<'_>, index: usize, parse: fn(&str) -> Option<T>) -> rusqlite::Result<T> {
    let text: String = row.get(index)?;
    parse(&text).ok_or_else(|| unknown_value(index, &text))
}

fn optional_variant<T>(
    row: &Row<'_>,
    index: usize,
    parse: fn(&str) -> Option<T>,
) -> rusqlite::Result<Option<T>> {
    let text: Option<String> = row.get(index)?;
    text.map(|text| parse(&text).ok_or_else(|| unknown_value(index, &text)))
        .transpose()
}

/// Decode one row selected with [`COLUMNS`].
pub(super) fn read_message(row: &Row<'_>) -> rusqlite::Result<MessageRow> {
    Ok(MessageRow {
        message_id: row.get(0)?,
        run_id: row.get(1)?,
        run_seq: row.get(2)?,
        from_kind: variant(row, 3, SenderKind::parse)?,
        from_worker_id: row.get(4)?,
        from_generation: row.get(5)?,
        from_path: row.get(6)?,
        to_worker_id: row.get(7)?,
        to_path: row.get(8)?,
        relation: variant(row, 9, Relation::parse)?,
        kind: variant(row, 10, MessageKind::parse)?,
        authority: variant(row, 11, Authority::parse)?,
        re_message_id: row.get(12)?,
        interrupt: row.get(13)?,
        outcome: optional_variant(row, 14, Outcome::parse)?,
        metrics_json: row.get(15)?,
        text: row.get(16)?,
        artifacts_json: row.get(17)?,
        idempotency_key: row.get(18)?,
        event: optional_variant(row, 19, SystemEvent::parse)?,
        about_worker_id: row.get(20)?,
        result_source: optional_variant(row, 21, ResultSource::parse)?,
        resolved_at_ms: row.get(22)?,
        resolution: optional_variant(row, 23, Resolution::parse)?,
        created_at_ms: row.get(24)?,
        report_id: row.get(25)?,
    })
}
