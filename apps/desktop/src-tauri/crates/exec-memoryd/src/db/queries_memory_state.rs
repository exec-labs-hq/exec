//! Reading memories with their labels, author and status, and archiving them.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{
    Actor, ActorKind, EventAction, MemoryRecord, MemoryScopeKind, MemoryStatus, Via,
};

use super::queries_events::insert_event;

fn internal(e: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(e.to_string())
}

/// Every column `map_memory_row` reads, in order, plus the author of the `created` event.
pub const MEMORY_SELECT: &str = "SELECT m.id, m.scope_kind, m.scope_id, m.title, m.body, m.labels, m.applies_when, m.refs_json,
        m.status, m.revision, m.confirmed_count, m.archived_at, m.superseded_by,
        m.helpful_count, m.harmful_count, m.created_at, m.updated_at, m.last_used_at,
        (SELECT e.actor_kind FROM memory_events e WHERE e.memory_id = m.id AND e.action = 'created'
           ORDER BY e.created_at ASC, e.rowid ASC LIMIT 1),
        (SELECT e.actor_harness_id FROM memory_events e WHERE e.memory_id = m.id AND e.action = 'created'
           ORDER BY e.created_at ASC, e.rowid ASC LIMIT 1)
     FROM memories m";

pub fn split_labels(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_string).collect()
}

pub fn parse_scope(text: &str) -> MemoryScopeKind {
    if text.eq_ignore_ascii_case("user_global") || text.eq_ignore_ascii_case("userglobal") {
        MemoryScopeKind::UserGlobal
    } else {
        MemoryScopeKind::Project
    }
}

/// Explicit status parse: an unknown string is an error, never `Superseded`.
pub fn parse_status(text: &str) -> Result<MemoryStatus, MemoryProtocolError> {
    match text {
        "active" => Ok(MemoryStatus::Active),
        "archived" => Ok(MemoryStatus::Archived),
        "superseded" => Ok(MemoryStatus::Superseded),
        other => Err(MemoryProtocolError::Internal(format!(
            "unknown memory status {other:?}"
        ))),
    }
}

pub fn status_str(status: MemoryStatus) -> &'static str {
    match status {
        MemoryStatus::Active => "active",
        MemoryStatus::Archived => "archived",
        MemoryStatus::Superseded => "superseded",
    }
}

/// Map one `MEMORY_SELECT` row. An unknown status fails the row instead of hiding it.
pub fn map_memory_row(row: &Row) -> rusqlite::Result<MemoryRecord> {
    let scope: String = row.get(1)?;
    let labels: String = row.get(5)?;
    let refs: String = row.get(7)?;
    let status: String = row.get(8)?;
    let status = parse_status(&status).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(
            8,
            rusqlite::types::Type::Text,
            Box::new(std::io::Error::other(e.to_string())),
        )
    })?;
    let created_kind: Option<String> = row.get(18)?;
    Ok(MemoryRecord {
        id: row.get(0)?,
        scope_kind: parse_scope(&scope),
        scope_id: row.get(2)?,
        title: row.get(3)?,
        body: row.get(4)?,
        labels: split_labels(&labels),
        applies_when: row.get(6)?,
        refs: serde_json::from_str(&refs).unwrap_or_default(),
        status,
        revision: row.get::<_, i64>(9)? as u32,
        confirmed_count: row.get::<_, i64>(10)? as u32,
        archived_at: row.get(11)?,
        superseded_by: row.get(12)?,
        helpful_count: row.get(13)?,
        harmful_count: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
        last_used_at: row.get(17)?,
        created_by: Actor {
            kind: if created_kind.as_deref() == Some("agent") {
                ActorKind::Agent
            } else {
                ActorKind::User
            },
            harness_id: row.get(19)?,
        },
    })
}

/// One memory by id, whatever its status. Callers that face agents filter on status.
pub fn read_memory(
    conn: &Connection,
    memory_id: &str,
) -> Result<MemoryRecord, MemoryProtocolError> {
    conn.query_row(
        &format!("{MEMORY_SELECT} WHERE m.id = ?1"),
        params![memory_id],
        map_memory_row,
    )
    .optional()
    .map_err(internal)?
    .ok_or_else(|| MemoryProtocolError::NotFound(format!("Memory {memory_id} not found")))
}

fn set_fts(conn: &Connection, record: &MemoryRecord) -> Result<(), MemoryProtocolError> {
    conn.execute(
        "DELETE FROM memory_fts WHERE memory_id = ?1",
        params![record.id],
    )
    .map_err(internal)?;
    conn.execute(
        "INSERT INTO memory_fts (memory_id, title, body, search_tokens) VALUES (?1, ?2, ?3, ?4)",
        params![
            record.id,
            record.title,
            record.body,
            super::queries_memory::search_tokens(
                &record.labels,
                record.applies_when.as_deref(),
                &record.refs
            ),
        ],
    )
    .map_err(internal)?;
    Ok(())
}

/// Active to archived. Idempotent. Only a person archives, so callers pass the person.
pub fn archive_memory(
    conn: &mut Connection,
    memory_id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    change_state(conn, memory_id, actor, via, MemoryStatus::Archived)
}

/// Archived to active. Idempotent.
pub fn restore_memory(
    conn: &mut Connection,
    memory_id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    change_state(conn, memory_id, actor, via, MemoryStatus::Active)
}

fn change_state(
    conn: &mut Connection,
    memory_id: &str,
    actor: &Actor,
    via: Via,
    target: MemoryStatus,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let current = read_memory(&tx, memory_id)?;
    if current.status == target {
        return Ok(current);
    }
    if current.status == MemoryStatus::Superseded {
        return Err(MemoryProtocolError::InvalidRequest(
            "A replaced memory cannot be archived or restored".into(),
        ));
    }
    let now = Utc::now().timestamp();
    let (archived_at, action): (Option<i64>, EventAction) = match target {
        MemoryStatus::Archived => (Some(now), EventAction::Archived),
        _ => (None, EventAction::Restored),
    };
    tx.execute(
        "UPDATE memories SET status = ?1, archived_at = ?2, updated_at = ?3 WHERE id = ?4",
        params![status_str(target), archived_at, now, memory_id],
    )
    .map_err(internal)?;
    let updated = read_memory(&tx, memory_id)?;
    // Keep archived rows indexed so intake can detect semantic re-adds. Agent search
    // separately filters `m.status = 'active'`.
    set_fts(&tx, &updated)?;
    insert_event(&tx, memory_id, action, actor, via, None)?;
    tx.commit().map_err(internal)?;
    Ok(updated)
}
