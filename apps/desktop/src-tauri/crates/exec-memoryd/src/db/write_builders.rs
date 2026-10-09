//! Pure preparation of note changes, shared by intake and candidate approval.
use super::{
    note_access,
    write_operations::{self, Effects, Intent},
};
use crate::notes::{Lane, Note, NoteRead, NoteScope};
use exec_memory_protocol::{Actor, MemoryDraft, MemoryProtocolError, MemoryStatus, Via};
use rusqlite::Connection;

pub fn new_note(draft: &MemoryDraft, actor: &Actor, via: Via, id: &str) -> Note {
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let by = if actor.kind == exec_memory_protocol::ActorKind::User {
        "user".into()
    } else {
        actor
            .harness_id
            .as_ref()
            .map(|id| format!("agent:{id}"))
            .unwrap_or("agent".into())
    };
    let mut note = Note {
        id: id.into(),
        scope: NoteScope::from_kind(draft.scope_kind),
        title: draft.title.clone(),
        status: MemoryStatus::Active,
        labels: draft.labels.clone(),
        applies_when: draft.applies_when.clone(),
        refs: draft.refs.clone(),
        revision: 1,
        created: now.clone(),
        created_by: by.clone(),
        updated: now,
        updated_by: by,
        archived_at: None,
        superseded_by: None,
        body: draft.body(),
        revisions: vec![],
        unknown_fields: vec![],
    };
    note.add_revision(actor, via, "created");
    note
}
pub fn edited(
    current: &Note,
    draft: &MemoryDraft,
    actor: &Actor,
    via: Via,
    action: &str,
) -> Result<Note, MemoryProtocolError> {
    let mut note = current.clone();
    note.title = draft.title.clone();
    note.body = draft.body();
    note.labels = draft.labels.clone();
    note.applies_when = draft.applies_when.clone();
    note.refs = draft.refs.clone();
    note.scope = NoteScope::from_kind(draft.scope_kind);
    advance(&mut note, actor, via, action)?;
    Ok(note)
}
pub fn advance(
    note: &mut Note,
    actor: &Actor,
    via: Via,
    action: &str,
) -> Result<(), MemoryProtocolError> {
    note.revision = note.revision.checked_add(1).ok_or_else(|| {
        MemoryProtocolError::InvalidRequest("Memory revision limit reached".into())
    })?;
    note.add_revision(actor, via, action);
    Ok(())
}
#[allow(clippy::too_many_arguments)]
pub fn commit(
    conn: &Connection,
    operation: &str,
    kind: &str,
    changes: Vec<(Lane, Note, Option<NoteRead>)>,
    effects: Effects,
    result_id: &str,
    request_hash: &str,
) -> Result<exec_memory_protocol::MemoryRecord, MemoryProtocolError> {
    let store = note_access::store(conn)?;
    let mut steps = vec![];
    for (index, (lane, note, expected)) in changes.iter().enumerate() {
        super::write_operations::assert_available(conn, lane, &note.id)?;
        steps.push(write_operations::prepare_step(
            &store,
            operation,
            index,
            lane,
            note,
            expected.as_ref(),
        )?);
    }
    write_operations::execute(
        conn,
        operation,
        kind,
        Intent {
            request_hash: request_hash.into(),
            steps,
            effects,
            result_id: result_id.into(),
        },
    )
}
