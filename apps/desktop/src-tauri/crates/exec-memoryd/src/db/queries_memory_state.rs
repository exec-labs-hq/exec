//! Note-backed state reads and checked status changes.
use super::{note_access, queries_memory::get_any};
use exec_memory_protocol::{
    Actor, MemoryProtocolError, MemoryRecord, MemoryScopeKind, MemoryStatus, NoteReadRef, Via,
};
use rusqlite::Connection;
pub fn split_labels(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_string).collect()
}
pub fn parse_scope(text: &str) -> MemoryScopeKind {
    if matches!(text, "user_global" | "userglobal" | "personal") {
        MemoryScopeKind::UserGlobal
    } else {
        MemoryScopeKind::Project
    }
}
pub fn parse_status(text: &str) -> Result<MemoryStatus, MemoryProtocolError> {
    match text {
        "active" => Ok(MemoryStatus::Active),
        "archived" => Ok(MemoryStatus::Archived),
        "superseded" => Ok(MemoryStatus::Superseded),
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Invalid memory status".into(),
        )),
    }
}
pub fn status_str(status: MemoryStatus) -> &'static str {
    match status {
        MemoryStatus::Active => "active",
        MemoryStatus::Archived => "archived",
        MemoryStatus::Superseded => "superseded",
    }
}
pub fn read_memory(conn: &Connection, id: &str) -> Result<MemoryRecord, MemoryProtocolError> {
    get_any(conn, id)
}
pub fn set_checked(
    conn: &Connection,
    id: &str,
    read_ref: Option<&NoteReadRef>,
    status: MemoryStatus,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    set_checked_operation(conn, id, read_ref, status, actor, via, None)
}
pub fn set_checked_operation(
    conn: &Connection,
    id: &str,
    read_ref: Option<&NoteReadRef>,
    status: MemoryStatus,
    actor: &Actor,
    via: Via,
    operation: Option<&str>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    set_checked_operation_with_hash(conn, id, read_ref, status, actor, via, operation, None)
}
#[allow(clippy::too_many_arguments)]
pub fn set_checked_operation_with_hash(
    conn: &Connection,
    id: &str,
    read_ref: Option<&NoteReadRef>,
    status: MemoryStatus,
    actor: &Actor,
    via: Via,
    operation: Option<&str>,
    hash: Option<&str>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let operation = operation
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let request_hash = hash.map(str::to_string).map(Ok).unwrap_or_else(|| {
        super::write_operations::request_hash(&("status", id, read_ref, status, actor, via))
    })?;
    if let Some(done) = super::write_operations::require_request(conn, &operation, &request_hash)? {
        return Ok(done);
    }
    let read_ref = read_ref.ok_or_else(|| {
        MemoryProtocolError::Conflict("Read this memory again before changing it".into())
    })?;
    let (_store, lane, current) = note_access::pinned(conn, read_ref)?;
    super::write_operations::assert_available(conn, &lane, id)?;
    if current.note.id != id {
        return Err(MemoryProtocolError::Unauthorized(
            "The memory reference names another note".into(),
        ));
    }
    if current.note.status == status {
        return super::write_operations::execute(
            conn,
            &operation,
            "status",
            super::write_operations::Intent {
                request_hash,
                steps: vec![super::write_operation_model::prepare_verify(
                    &lane, &current,
                )?],
                effects: Default::default(),
                result_id: id.into(),
            },
        );
    }
    if current.note.status == MemoryStatus::Superseded {
        return Err(MemoryProtocolError::InvalidRequest(
            "A replaced memory cannot be archived or restored".into(),
        ));
    }
    let mut note = current.note.clone();
    note.status = status;
    note.archived_at = if status == MemoryStatus::Archived {
        Some(chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string())
    } else {
        None
    };
    super::write_builders::advance(
        &mut note,
        actor,
        via,
        if status == MemoryStatus::Archived {
            "archived"
        } else {
            "restored"
        },
    )?;
    super::write_builders::commit(
        conn,
        &operation,
        "status",
        vec![(lane, note, Some(current))],
        super::write_operations::Effects::default(),
        id,
        &request_hash,
    )
}
pub fn archive_memory(
    conn: &mut Connection,
    id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let current = read_memory(conn, id)?;
    set_checked(
        conn,
        id,
        current.read_ref.as_ref(),
        MemoryStatus::Archived,
        actor,
        via,
    )
}
pub fn restore_memory(
    conn: &mut Connection,
    id: &str,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let current = read_memory(conn, id)?;
    set_checked(
        conn,
        id,
        current.read_ref.as_ref(),
        MemoryStatus::Active,
        actor,
        via,
    )
}
