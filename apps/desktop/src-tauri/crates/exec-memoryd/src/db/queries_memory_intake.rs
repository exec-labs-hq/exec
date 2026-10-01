//! Atomic state changes used only by the direct memory-intake path.

use chrono::Utc;
use rusqlite::{params, Connection, TransactionBehavior};
use uuid::Uuid;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{Actor, EventAction, MemoryDraft, MemoryRecord, MemoryStatus, Via};

use super::queries_events::insert_event;
use super::queries_memory::{scope_str, search_tokens};
use super::queries_memory_state::read_memory;
use crate::fingerprint::memory_fingerprint;

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

fn update_fts(conn: &Connection, memory: &MemoryRecord) -> Result<(), MemoryProtocolError> {
    conn.execute("DELETE FROM memory_fts WHERE memory_id = ?1", [&memory.id])
        .map_err(internal)?;
    conn.execute(
        "INSERT INTO memory_fts (memory_id, title, body, search_tokens) VALUES (?1, ?2, ?3, ?4)",
        params![
            memory.id,
            memory.title,
            memory.body,
            search_tokens(&memory.labels, memory.applies_when.as_deref(), &memory.refs),
        ],
    )
    .map_err(internal)?;
    Ok(())
}

/// Record that an active memory already states the submitted fact.
pub fn confirm_memory(
    conn: &mut Connection,
    memory_id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let updated = confirm_memory_in_transaction(&tx, memory_id, actor, via)?;
    tx.commit().map_err(internal)?;
    Ok(updated)
}

/// Records a confirmation inside a caller-owned transaction.
pub(crate) fn confirm_memory_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    memory_id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let current = read_memory(tx, memory_id)?;
    if current.status != MemoryStatus::Active {
        return Err(MemoryProtocolError::InvalidRequest(
            "Only active memories can be confirmed".into(),
        ));
    }
    tx.execute(
        "UPDATE memories SET confirmed_count = confirmed_count + 1, revision = revision + 1, updated_at = ?1 WHERE id = ?2",
        params![Utc::now().timestamp(), memory_id],
    )
    .map_err(internal)?;
    insert_event(tx, memory_id, EventAction::Confirmed, actor, via, None)?;
    read_memory(tx, memory_id)
}

/// Keep a person's archived choice intact and record the blocked re-add attempt.
pub fn block_archived_memory(
    conn: &mut Connection,
    memory_id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let blocked = block_archived_memory_in_transaction(&tx, memory_id, actor, via)?;
    tx.commit().map_err(internal)?;
    Ok(blocked)
}

/// Records a blocked re-add attempt inside a caller-owned transaction.
pub(crate) fn block_archived_memory_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    memory_id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let current = read_memory(tx, memory_id)?;
    if current.status != MemoryStatus::Archived {
        return Err(MemoryProtocolError::InvalidRequest(
            "Only archived memories can block a re-add".into(),
        ));
    }
    insert_event(tx, memory_id, EventAction::BlockedAttempt, actor, via, None)?;
    Ok(current)
}

/// Add only novel lines to an active memory and record one `extended` event.
pub fn extend_memory(
    conn: &mut Connection,
    memory_id: &str,
    lines: &[String],
    added_lines: &[String],
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let updated = extend_memory_in_transaction(&tx, memory_id, lines, added_lines, actor, via)?;
    tx.commit().map_err(internal)?;
    Ok(updated)
}

pub(crate) fn extend_memory_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    memory_id: &str,
    lines: &[String],
    added_lines: &[String],
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let current = read_memory(tx, memory_id)?;
    if current.status != MemoryStatus::Active {
        return Err(MemoryProtocolError::InvalidRequest(
            "Only active memories can be extended".into(),
        ));
    }
    let now = Utc::now().timestamp();
    let body = lines.join("\n");
    let fingerprint = memory_fingerprint(&current.title, lines);
    tx.execute(
        "UPDATE memories SET body = ?1, fingerprint = ?2, content_hash = ?2,
                revision = revision + 1, updated_at = ?3 WHERE id = ?4",
        params![body, fingerprint, now, memory_id],
    )
    .map_err(internal)?;
    let updated = read_memory(tx, memory_id)?;
    update_fts(tx, &updated)?;
    let detail = serde_json::json!({ "added_lines": added_lines });
    insert_event(
        tx,
        memory_id,
        EventAction::Extended,
        actor,
        via,
        Some(&detail),
    )?;
    Ok(updated)
}

/// Replace an active memory with a new direct write in one transaction.
pub fn replace_memory(
    conn: &mut Connection,
    old_memory_id: &str,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let created = replace_memory_in_transaction(&tx, old_memory_id, draft, actor, via)?;
    tx.commit().map_err(internal)?;
    Ok(created)
}

pub(crate) fn replace_memory_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    old_memory_id: &str,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let old = read_memory(tx, old_memory_id)?;
    if old.status != MemoryStatus::Active
        || old.scope_kind != draft.scope_kind
        || old.scope_id != draft.scope_id
    {
        return Err(MemoryProtocolError::InvalidRequest(
            "Choose an active memory in the same scope".into(),
        ));
    }
    let id = format!("mem_{}", Uuid::new_v4());
    let now = Utc::now().timestamp();
    let body = draft.body();
    let fingerprint = memory_fingerprint(&draft.title, &draft.lines);
    tx.execute(
        "INSERT INTO memories (id, scope_kind, scope_id, title, body, labels, applies_when, refs_json,
                               fingerprint, status, content_hash, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'active', ?9, ?10, ?10)",
        params![
            id,
            scope_str(draft.scope_kind),
            draft.scope_id,
            draft.title,
            body,
            draft.labels.join(" "),
            draft.applies_when,
            serde_json::to_string(&draft.refs).map_err(internal)?,
            fingerprint,
            now,
        ],
    )
    .map_err(internal)?;
    let created = read_memory(tx, &id)?;
    update_fts(tx, &created)?;
    insert_event(tx, &id, EventAction::Created, actor, via, None)?;
    tx.execute(
        "UPDATE memories SET status = 'superseded', superseded_by = ?1,
                revision = revision + 1, updated_at = ?2 WHERE id = ?3",
        params![id, now, old_memory_id],
    )
    .map_err(internal)?;
    insert_event(tx, old_memory_id, EventAction::Replaced, actor, via, None)?;
    Ok(created)
}
