//! Compatibility query facade. Memory content exists only in note files.
use super::note_access;
pub use super::queries_memory_state::parse_scope;
use exec_memory_protocol::{
    Actor, CheckoutContext, MemoryDraft, MemoryProtocolError, MemoryRecord, MemoryScopeKind,
    NoteReadRef, RawDraft, Via,
};
use rusqlite::Connection;
pub fn scope_str(kind: MemoryScopeKind) -> &'static str {
    match kind {
        MemoryScopeKind::UserGlobal => "user_global",
        MemoryScopeKind::Project => "project",
    }
}
pub fn search_tokens(labels: &[String], applies: Option<&str>, refs: &[String]) -> String {
    labels
        .iter()
        .map(String::as_str)
        .chain(applies)
        .chain(refs.iter().map(String::as_str))
        .collect::<Vec<_>>()
        .join(" ")
}
pub fn get_memory(
    conn: &Connection,
    id: &str,
    project: Option<&str>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    get_scoped(conn, id, project, None)
}
pub fn get_scoped(
    conn: &Connection,
    id: &str,
    project: Option<&str>,
    checkout: Option<&CheckoutContext>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let records = if project.is_none() && checkout.is_none() {
        let store = note_access::store(conn)?;
        let lane = store.personal_lane().map_err(note_access::note_error)?;
        note_access::lane_records(conn, &store, &lane, None)?
    } else {
        note_access::all_records(conn, project, checkout, true)?
    };
    let mut selected = records
        .into_iter()
        .find(|m| m.id == id)
        .ok_or_else(|| MemoryProtocolError::NotFound("Memory not found".into()))?;
    note_access::hydrate_record(conn, &mut selected)?;
    Ok(selected)
}
pub fn insert_memory(
    conn: &mut Connection,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
    _detail: Option<&serde_json::Value>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    create(conn, draft, actor, via, None, None)
}
pub fn create(
    conn: &Connection,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
    id: Option<&str>,
    checkout: Option<&CheckoutContext>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    create_operation(conn, draft, actor, via, id, checkout, None)
}
#[allow(clippy::too_many_arguments)]
pub fn create_operation(
    conn: &Connection,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
    id: Option<&str>,
    checkout: Option<&CheckoutContext>,
    operation: Option<&str>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    create_operation_with_hash(conn, draft, actor, via, id, checkout, operation, None)
}
#[allow(clippy::too_many_arguments)]
pub fn create_operation_with_hash(
    conn: &Connection,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
    id: Option<&str>,
    checkout: Option<&CheckoutContext>,
    operation: Option<&str>,
    hash: Option<&str>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let operation = operation
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let request_hash = hash.map(str::to_string).map(Ok).unwrap_or_else(|| {
        super::write_operations::request_hash(&("create", draft, actor, via, checkout, id))
    })?;
    if let Some(done) = super::write_operations::require_request(conn, &operation, &request_hash)? {
        return Ok(done);
    }
    let store = note_access::store(conn)?;
    let lane =
        note_access::write_lane(conn, draft.scope_kind, draft.scope_id.as_deref(), checkout)?;
    let catalog = store.catalog(&lane).map_err(note_access::note_error)?;
    if !catalog.complete || !catalog.unreadable.is_empty() {
        return Err(MemoryProtocolError::InvalidRequest(
            "Memory catalog is incomplete".into(),
        ));
    }
    let fingerprint = crate::fingerprint::memory_fingerprint(&draft.title, &draft.lines);
    if catalog.entries.iter().any(|entry| {
        crate::fingerprint::memory_fingerprint(
            &entry.note.title,
            &entry
                .note
                .body
                .lines()
                .map(str::to_string)
                .collect::<Vec<_>>(),
        ) == fingerprint
    }) {
        return Err(MemoryProtocolError::InvalidRequest(
            "A memory already has the same content".into(),
        ));
    }
    let id = id
        .map(str::to_string)
        .unwrap_or_else(|| format!("mem_{}", uuid::Uuid::new_v4()));
    let note = super::write_builders::new_note(draft, actor, via, &id);
    super::write_builders::commit(
        conn,
        &operation,
        "create",
        vec![(lane, note, None)],
        super::write_operations::Effects::default(),
        &id,
        &request_hash,
    )
}
pub fn insert_memory_text(
    conn: &mut Connection,
    kind: MemoryScopeKind,
    scope: Option<&str>,
    title: &str,
    body: &str,
    labels: &[&str],
) -> Result<MemoryRecord, MemoryProtocolError> {
    let draft = MemoryDraft::tidy(RawDraft {
        title: title.into(),
        lines: body.lines().map(str::to_string).collect(),
        labels: labels.iter().map(|v| v.to_string()).collect(),
        applies_when: None,
        refs: vec![],
        scope_kind: kind,
        scope_id: scope.map(str::to_string),
    })
    .map_err(MemoryProtocolError::InvalidRequest)?;
    insert_memory(conn, &draft, &Actor::user(), Via::Ui, None)
}
pub fn update_checked(
    conn: &Connection,
    id: &str,
    draft: &MemoryDraft,
    read_ref: Option<&NoteReadRef>,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    update_checked_operation(conn, id, draft, read_ref, actor, via, None)
}
pub fn update_checked_operation(
    conn: &Connection,
    id: &str,
    draft: &MemoryDraft,
    read_ref: Option<&NoteReadRef>,
    actor: &Actor,
    via: Via,
    operation: Option<&str>,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let operation = operation
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let request_hash =
        super::write_operations::request_hash(&("update", id, draft, read_ref, actor, via))?;
    if let Some(done) = super::write_operations::require_request(conn, &operation, &request_hash)? {
        return Ok(done);
    }
    let reference = read_ref.ok_or_else(|| {
        MemoryProtocolError::Conflict("Read this memory again before changing it".into())
    })?;
    let (store, lane, current) = note_access::pinned(conn, reference)?;
    if current.note.id != id {
        return Err(MemoryProtocolError::Unauthorized(
            "The memory reference names another note".into(),
        ));
    }
    super::write_operations::assert_available(conn, &lane, id)?;
    let old_context = super::write_operation_model::lane_context(&lane)?;
    let same_scope = lane.scope().kind() == draft.scope_kind
        && old_context.as_ref().map(|c| c.project_id.as_str()) == draft.scope_id.as_deref();
    let note = super::write_builders::edited(&current.note, draft, actor, via, "edited")?;
    if same_scope {
        return super::write_builders::commit(
            conn,
            &operation,
            "edit",
            vec![(lane, note, Some(current))],
            super::write_operations::Effects::default(),
            id,
            &request_hash,
        );
    }
    let destination =
        note_access::write_lane(conn, draft.scope_kind, draft.scope_id.as_deref(), None)?;
    let catalog = store
        .catalog(&destination)
        .map_err(note_access::note_error)?;
    if !catalog.complete || !catalog.unreadable.is_empty() {
        return Err(MemoryProtocolError::Conflict(
            "Memory catalog is incomplete".into(),
        ));
    }
    if catalog.entries.iter().any(|e| e.note.id == id) {
        return Err(MemoryProtocolError::Conflict(
            "The destination already contains this memory".into(),
        ));
    }
    let put =
        super::write_operations::prepare_step(&store, &operation, 0, &destination, &note, None)?;
    let remove =
        super::write_operation_model::prepare_remove(&store, &operation, 1, &lane, &current)?;
    super::write_operations::execute(
        conn,
        &operation,
        "move",
        super::write_operations::Intent {
            request_hash,
            steps: vec![put, remove],
            effects: super::write_operations::Effects::default(),
            result_id: id.into(),
        },
    )
}
pub fn update_memory(
    conn: &mut Connection,
    id: &str,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
) -> Result<MemoryRecord, MemoryProtocolError> {
    let current = get_any(conn, id)?;
    update_checked(conn, id, draft, current.read_ref.as_ref(), actor, via)
}

pub(crate) fn get_any(conn: &Connection, id: &str) -> Result<MemoryRecord, MemoryProtocolError> {
    let mut selected = note_access::all_records(conn, None, None, true)?
        .into_iter()
        .find(|m| m.id == id)
        .ok_or_else(|| MemoryProtocolError::NotFound("Memory not found".into()))?;
    note_access::hydrate_record(conn, &mut selected)?;
    Ok(selected)
}
