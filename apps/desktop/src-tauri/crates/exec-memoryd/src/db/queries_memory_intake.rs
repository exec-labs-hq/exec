//! Intake mutations publish note stages before committing runtime effects.
use super::{
    note_access,
    queries_memory::get_any,
    write_builders,
    write_operations::{self, Audit, Effects},
};
use exec_memory_protocol::{
    Actor, EventAction, MemoryDraft, MemoryProtocolError, MemoryRecord, MemoryStatus, NoteReadRef,
    Via,
};
use rusqlite::Connection;

pub fn confirm_memory(
    conn: &mut Connection,
    id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    audit_memory(
        conn,
        id,
        EventAction::Confirmed,
        actor,
        via,
        &uuid::Uuid::new_v4().to_string(),
        Effects::default(),
    )
}
pub fn block_archived_memory(
    conn: &mut Connection,
    id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    audit_memory(
        conn,
        id,
        EventAction::BlockedAttempt,
        actor,
        via,
        &uuid::Uuid::new_v4().to_string(),
        Effects::default(),
    )
}
pub fn audit_memory(
    conn: &Connection,
    id: &str,
    action: EventAction,
    actor: &Actor,
    via: Via,
    operation: &str,
    mut effects: Effects,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let request_hash = effects.request_hash.clone().map(Ok).unwrap_or_else(|| {
        write_operations::request_hash(&("audit", id, action, actor, via, &effects))
    })?;
    if let Some(done) = write_operations::require_request(conn, operation, &request_hash)? {
        return Ok(done);
    }
    let (lane, read) = if let Some(reference) = effects.read_ref.as_ref() {
        let (_, lane, read) = note_access::pinned(conn, reference)?;
        (lane, read)
    } else {
        let current = get_any(conn, id)?;
        let (_, lane, read) = note_access::pinned(conn, current.read_ref.as_ref().unwrap())?;
        (lane, read)
    };
    if read.note.id != id {
        return Err(MemoryProtocolError::Unauthorized(
            "The audit reference names another note".into(),
        ));
    }
    write_operations::assert_available(conn, &lane, id)?;
    let expected = if action == EventAction::Confirmed {
        MemoryStatus::Active
    } else {
        MemoryStatus::Archived
    };
    if read.note.status != expected {
        return Err(MemoryProtocolError::InvalidRequest(
            "This memory no longer has the expected status".into(),
        ));
    }
    effects.audit = Some(Audit {
        action,
        actor: actor.clone(),
        via,
        detail: None,
    });
    write_operations::execute(
        conn,
        operation,
        "audit",
        write_operations::Intent {
            request_hash,
            steps: vec![super::write_operation_model::prepare_verify(&lane, &read)?],
            effects,
            result_id: id.into(),
        },
    )
}
// Compatibility facade keeps explicit caller, precondition and durable operation inputs.
#[allow(clippy::too_many_arguments)]
pub fn extend_checked(
    conn: &Connection,
    id: &str,
    lines: &[String],
    added: &[String],
    reference: &NoteReadRef,
    actor: &Actor,
    via: Via,
    operation: &str,
    effects: Effects,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let request_hash = effects.request_hash.clone().map(Ok).unwrap_or_else(|| {
        write_operations::request_hash(&(
            "append", id, lines, added, reference, actor, via, &effects,
        ))
    })?;
    if let Some(done) = write_operations::require_request(conn, operation, &request_hash)? {
        return Ok(done);
    }
    let (_, lane, current) = note_access::pinned(conn, reference)?;
    if current.note.id != id || current.note.status != MemoryStatus::Active {
        return Err(MemoryProtocolError::Conflict(
            "The extension target changed".into(),
        ));
    }
    let mut note = current.note.clone();
    note.body = lines.join("\n");
    write_builders::advance(&mut note, actor, via, "appended")?;
    if let Some(revision) = note.revisions.first_mut() {
        revision.note = Some(serde_json::json!({"added_lines":added}).to_string());
    }
    write_builders::commit(
        conn,
        operation,
        "append",
        vec![(lane, note, Some(current))],
        effects,
        id,
        &request_hash,
    )
}
pub fn extend_memory(
    conn: &mut Connection,
    id: &str,
    lines: &[String],
    added: &[String],
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let memory = get_any(conn, id)?;
    let reference = memory.read_ref.as_ref().ok_or_else(|| {
        MemoryProtocolError::Conflict("Read this memory again before changing it".into())
    })?;
    extend_checked(
        conn,
        id,
        lines,
        added,
        reference,
        actor,
        via,
        &uuid::Uuid::new_v4().to_string(),
        Effects::default(),
    )
}
// Compatibility facade keeps explicit caller, precondition and durable operation inputs.
#[allow(clippy::too_many_arguments)]
pub fn replace_checked(
    conn: &Connection,
    id: &str,
    draft: &MemoryDraft,
    reference: &NoteReadRef,
    actor: &Actor,
    via: Via,
    operation: &str,
    effects: Effects,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let request_hash = effects.request_hash.clone().map(Ok).unwrap_or_else(|| {
        write_operations::request_hash(&("replace", id, draft, reference, actor, via, &effects))
    })?;
    if let Some(done) = write_operations::require_request(conn, operation, &request_hash)? {
        return Ok(done);
    }
    let (_, lane, current) = note_access::pinned(conn, reference)?;
    let context = super::write_operation_model::lane_context(&lane)?;
    if current.note.id != id
        || current.note.status != MemoryStatus::Active
        || current.note.scope.kind() != draft.scope_kind
        || context.as_ref().map(|c| c.project_id.as_str()) != draft.scope_id.as_deref()
    {
        return Err(MemoryProtocolError::InvalidRequest(
            "Choose an active memory in the same scope".into(),
        ));
    }
    let successor = format!("mem_{}", uuid::Uuid::new_v4());
    let created = write_builders::new_note(draft, actor, via, &successor);
    let mut predecessor = current.note.clone();
    predecessor.status = MemoryStatus::Superseded;
    predecessor.superseded_by = Some(successor.clone());
    write_builders::advance(&mut predecessor, actor, via, "superseded")?;
    write_builders::commit(
        conn,
        operation,
        "replace",
        vec![
            (lane.clone(), created, None),
            (lane, predecessor, Some(current)),
        ],
        effects,
        &successor,
        &request_hash,
    )
}
pub fn replace_memory(
    conn: &mut Connection,
    id: &str,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let memory = get_any(conn, id)?;
    let reference = memory.read_ref.as_ref().ok_or_else(|| {
        MemoryProtocolError::Conflict("Read this memory again before changing it".into())
    })?;
    replace_checked(
        conn,
        id,
        draft,
        reference,
        actor,
        via,
        &uuid::Uuid::new_v4().to_string(),
        Effects::default(),
    )
}

// Curation owns the surrounding terminal transaction, so these runtime-only effects share it.
pub(crate) fn confirm_memory_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let current = get_any(tx, id)?;
    if current.status != MemoryStatus::Active {
        return Err(MemoryProtocolError::Conflict(
            "The memory status changed".into(),
        ));
    }
    tx.execute("INSERT INTO memory_usage(memory_id,confirmed_count) VALUES(?1,1) ON CONFLICT(memory_id) DO UPDATE SET confirmed_count=confirmed_count+1",[id]).map_err(super::note_runtime::internal)?;
    super::queries_events::insert_event(tx, id, EventAction::Confirmed, actor, via, None)?;
    get_any(tx, id)
}
pub(crate) fn block_archived_memory_in_transaction(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let current = get_any(tx, id)?;
    if current.status != MemoryStatus::Archived {
        return Err(MemoryProtocolError::Conflict(
            "The memory status changed".into(),
        ));
    }
    super::queries_events::insert_event(tx, id, EventAction::BlockedAttempt, actor, via, None)?;
    Ok(current)
}
