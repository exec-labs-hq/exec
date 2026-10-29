//! The one hub-and-spoke message ledger: append, replay, coalesce, and bound.
//!
//! Every function takes the caller's connection. A writer calls it inside its
//! own `BEGIN IMMEDIATE` transaction, so a message, its run sequence, and any
//! status it evicts commit or vanish together, and the sequence a Run hands out
//! never has a gap. Reading is in `message_rows.rs` and `inbox.rs`.

use rusqlite::{named_params, params, Connection, OptionalExtension};

use super::inbox::CURSOR;
use super::message_rows::{message_by_id, read_message, MessageRow, COLUMNS};
use crate::orchestration::delegation_policy::{
    INBOX_SOFT_UNREAD_MAX, INBOX_UNREAD_MAX, SEND_WINDOW_MS,
};
use crate::orchestration::message::{
    Authority, InboxClass, MessageKind, Outcome, Relation, ResultSource, SenderKind, SystemEvent,
};
use crate::store::db_error;

/// Who wrote a message, as the ledger records it.
///
/// An agent's fields come from its verified capability and the ledger, never
/// from a tool argument. A user or the system carries a fixed label as its path.
#[derive(Debug, Clone, Copy)]
pub struct Sender<'a> {
    pub kind: SenderKind,
    pub worker_id: Option<&'a str>,
    pub generation: Option<i64>,
    pub path: &'a str,
}

/// One message to append.
#[derive(Debug, Clone, Copy)]
pub struct NewMessage<'a> {
    pub run_id: &'a str,
    pub from: Sender<'a>,
    pub to_worker_id: &'a str,
    pub to_path: &'a str,
    pub relation: Relation,
    pub kind: MessageKind,
    pub authority: Authority,
    pub re_message_id: Option<&'a str>,
    pub interrupt: bool,
    pub outcome: Option<Outcome>,
    pub metrics_json: Option<&'a str>,
    pub text: &'a str,
    pub artifacts_json: &'a str,
    /// Makes a replay of the same send return the original row.
    pub idempotency_key: &'a str,
    pub event: Option<SystemEvent>,
    pub about_worker_id: Option<&'a str>,
    pub result_source: Option<ResultSource>,
    /// The report holding the whole of this result, already chosen by the sender's transaction.
    pub report_id: Option<&'a str>,
    pub now_ms: i64,
}

/// What appending a message did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InsertOutcome {
    Inserted(MessageRow),
    /// The same sender already sent this exact key to this recipient.
    Replayed(MessageRow),
    /// The recipient's inbox is full of messages that must not be dropped.
    InboxFull,
}

/// Append `new` to its Run's ledger, or report why it was not appended.
pub fn insert_message(
    connection: &Connection,
    new: &NewMessage<'_>,
) -> Result<InsertOutcome, String> {
    if let Some(original) = replayed(connection, new)? {
        return Ok(InsertOutcome::Replayed(original));
    }
    // Decide first and change nothing until the message is certain to be stored,
    // so a refusal leaves the ledger exactly as it was.
    let evict = match room_for(connection, new)? {
        Room::Full => return Ok(InsertOutcome::InboxFull),
        Room::Fits => None,
        Room::AfterEvicting(message_id) => Some(message_id),
    };
    if is_agent_status(new) {
        coalesce_status(connection, new)?;
    }
    if let Some(message_id) = evict {
        connection
            .execute(
                "DELETE FROM orchestration_messages WHERE message_id = ?1",
                params![message_id],
            )
            .map_err(db_error)?;
    }
    let run_seq = next_run_seq(connection, new.run_id)?;
    let message_id = format!("msg_{}", uuid::Uuid::new_v4().simple());
    connection
        .execute(
            "INSERT INTO orchestration_messages(
               message_id, run_id, run_seq, from_kind, from_worker_id, from_generation, from_path,
               to_worker_id, to_path, relation, kind, authority, re_message_id, interrupt, outcome,
               metrics_json, text, artifacts_json, idempotency_key, event, about_worker_id,
               result_source, report_id, created_at_ms
             ) VALUES(
               :message_id, :run_id, :run_seq, :from_kind, :from_worker_id, :from_generation,
               :from_path, :to_worker_id, :to_path, :relation, :kind, :authority, :re_message_id,
               :interrupt, :outcome, :metrics_json, :text, :artifacts_json, :idempotency_key,
               :event, :about_worker_id, :result_source, :report_id, :now_ms
             )",
            named_params! {
                ":message_id": message_id,
                ":run_id": new.run_id,
                ":run_seq": run_seq,
                ":from_kind": new.from.kind.as_str(),
                ":from_worker_id": new.from.worker_id,
                ":from_generation": new.from.generation,
                ":from_path": new.from.path,
                ":to_worker_id": new.to_worker_id,
                ":to_path": new.to_path,
                ":relation": new.relation.as_str(),
                ":kind": new.kind.as_str(),
                ":authority": new.authority.as_str(),
                ":re_message_id": new.re_message_id,
                ":interrupt": new.interrupt,
                ":outcome": new.outcome.map(Outcome::as_str),
                ":metrics_json": new.metrics_json,
                ":text": new.text,
                ":artifacts_json": new.artifacts_json,
                ":idempotency_key": new.idempotency_key,
                ":event": new.event.map(SystemEvent::as_str),
                ":about_worker_id": new.about_worker_id,
                ":result_source": new.result_source.map(ResultSource::as_str),
                ":report_id": new.report_id,
                ":now_ms": new.now_ms,
            },
        )
        .map_err(db_error)?;
    if new.from.kind == SenderKind::Agent {
        connection
            .execute(
                "DELETE FROM orchestration_send_events WHERE run_id = ?1 AND created_at_ms <= ?2",
                params![new.run_id, new.now_ms - SEND_WINDOW_MS],
            )
            .map_err(db_error)?;
        connection.execute(
            "INSERT INTO orchestration_send_events(run_id, from_path, to_worker_id, interrupt, created_at_ms)
             VALUES(?1, ?2, ?3, ?4, ?5)",
            params![new.run_id, new.from.path, new.to_worker_id, new.interrupt, new.now_ms],
        ).map_err(db_error)?;
    }
    message_by_id(connection, &message_id)?
        .map(InsertOutcome::Inserted)
        .ok_or_else(|| "A message vanished inside its own transaction.".to_string())
}

fn replayed(connection: &Connection, new: &NewMessage<'_>) -> Result<Option<MessageRow>, String> {
    find_sent(
        connection,
        new.run_id,
        new.from.path,
        new.idempotency_key,
        Some(new.to_worker_id),
    )
}

/// The message `from_path` already sent under `key`, to `to_worker_id` when given.
///
/// This is what makes a repeated send return its first receipt, and what a
/// finished worker may still ask for.
pub(super) fn find_sent(
    connection: &Connection,
    run_id: &str,
    from_path: &str,
    key: &str,
    to_worker_id: Option<&str>,
) -> Result<Option<MessageRow>, String> {
    connection
        .query_row(
            &format!(
                "SELECT {COLUMNS} FROM orchestration_messages
                 WHERE run_id = ?1 AND from_path = ?2 AND idempotency_key = ?3
                   AND (?4 IS NULL OR to_worker_id = ?4)
                 ORDER BY run_seq LIMIT 1"
            ),
            params![run_id, from_path, key, to_worker_id],
            read_message,
        )
        .optional()
        .map_err(db_error)
}

/// An agent's own progress note, as opposed to a system status that reports an event.
fn is_agent_status(new: &NewMessage<'_>) -> bool {
    new.kind == MessageKind::Status && new.from.kind == SenderKind::Agent && new.event.is_none()
}

/// The unread statuses `new` replaces: older ones from the same sender to the
/// same recipient. Binds `?1` recipient, `?2` Run, `?3` sender path, and `?4`
/// whether `new` is an agent status at all, which makes the predicate false.
const REPLACED: &str = "(?4 AND run_id = ?2 AND from_path = ?3 AND kind = 'status'
    AND from_kind = 'agent' AND event IS NULL)";

/// Keep only the newest unread status from one sender to one recipient.
fn coalesce_status(connection: &Connection, new: &NewMessage<'_>) -> Result<(), String> {
    connection
        .execute(
            &format!(
                "DELETE FROM orchestration_messages
                 WHERE to_worker_id = ?1 AND {REPLACED} AND run_seq > {CURSOR}"
            ),
            params![new.to_worker_id, new.run_id, new.from.path, true],
        )
        .map_err(db_error)?;
    Ok(())
}

/// What a full inbox does with one more message.
enum Room {
    Fits,
    /// It fits once this oldest unread status is dropped.
    AfterEvicting(String),
    Full,
}

/// Whether the recipient has room for `new`, and what has to go if it does not.
///
/// A result and anything the system writes always fit: there is at most one
/// result per child, and a lifecycle fact must reach its reader. Statuses that
/// `new` itself replaces do not count, since they are gone once it lands.
fn room_for(connection: &Connection, new: &NewMessage<'_>) -> Result<Room, String> {
    let class = new.kind.inbox_class();
    if class == InboxClass::Exempt || new.from.kind == SenderKind::System {
        return Ok(Room::Fits);
    }
    let args = params![
        new.to_worker_id,
        new.run_id,
        new.from.path,
        is_agent_status(new)
    ];
    let (soft, total): (i64, i64) = connection
        .query_row(
            &format!(
                "SELECT COALESCE(SUM(kind IN ('status', 'hint')), 0), COUNT(*)
                 FROM orchestration_messages
                 WHERE to_worker_id = ?1 AND run_seq > {CURSOR} AND NOT {REPLACED}
                   AND from_kind IN ('agent', 'user')
                   AND kind IN ('status', 'hint', 'directive', 'question', 'answer')"
            ),
            args,
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_error)?;
    if total < INBOX_UNREAD_MAX && (class == InboxClass::Control || soft < INBOX_SOFT_UNREAD_MAX) {
        return Ok(Room::Fits);
    }
    let oldest_status: Option<String> = connection
        .query_row(
            &format!(
                "SELECT message_id FROM orchestration_messages
                 WHERE to_worker_id = ?1 AND run_seq > {CURSOR} AND NOT {REPLACED}
                   AND kind = 'status' AND from_kind IN ('agent', 'user')
                 ORDER BY run_seq LIMIT 1"
            ),
            args,
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Ok(oldest_status.map_or(Room::Full, Room::AfterEvicting))
}

fn next_run_seq(connection: &Connection, run_id: &str) -> Result<i64, String> {
    connection
        .query_row(
            "UPDATE runs SET message_seq = message_seq + 1 WHERE id = ?1 RETURNING message_seq",
            params![run_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?
        .ok_or_else(|| "That run does not exist.".to_string())
}
