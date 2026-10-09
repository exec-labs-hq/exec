//! Durable operation metadata. Rendered note bytes live only in the private spool.
use super::note_access;
use crate::notes::{Lane, Note, NoteRead, NoteScope, NoteStore};
use exec_memory_protocol::{
    Actor, CheckoutContext, EventAction, MemoryProtocolError, NoteReadRef, Via,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub struct Step {
    #[serde(default)]
    pub verify_only: bool,
    #[serde(default)]
    pub remove: bool,
    pub checkout: Option<CheckoutContext>,
    pub lane_identity: (u64, u64),
    pub id: String,
    pub filename: String,
    pub expected_revision: Option<u32>,
    pub expected_hash: Option<String>,
    pub intended_hash: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Effects {
    #[serde(default)]
    pub read_ref: Option<NoteReadRef>,
    #[serde(default)]
    pub request_hash: Option<String>,
    pub candidate_id: Option<String>,
    pub relation: Option<String>,
    pub target_id: Option<String>,
    pub audit: Option<Audit>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Audit {
    pub action: EventAction,
    pub actor: Actor,
    pub via: Via,
    pub detail: Option<serde_json::Value>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Intent {
    pub request_hash: String,
    pub steps: Vec<Step>,
    pub effects: Effects,
    pub result_id: String,
}

pub fn lane_context(lane: &Lane) -> Result<Option<CheckoutContext>, MemoryProtocolError> {
    if lane.scope() == NoteScope::Personal {
        return Ok(None);
    }
    let root = lane
        .path()
        .parent()
        .and_then(|p| p.parent())
        .ok_or_else(|| MemoryProtocolError::InvalidRequest("Invalid project note lane".into()))?;
    let root_path = root.to_string_lossy().into_owned();
    let project_id = crate::scope::resolve_memory_scope(&root_path)
        .ok_or_else(|| MemoryProtocolError::Unauthorized("The project checkout changed".into()))?;
    Ok(Some(CheckoutContext {
        project_id,
        root_path,
        session_id: None,
    }))
}
pub fn prepare_step(
    store: &NoteStore,
    operation: &str,
    index: usize,
    lane: &Lane,
    note: &Note,
    expected: Option<&NoteRead>,
) -> Result<Step, MemoryProtocolError> {
    let bytes = crate::notes::render(note).map_err(note_access::note_error)?;
    store
        .recovery_spool()
        .prepare(&step_id(operation, index), &bytes, None)
        .map_err(note_access::note_error)?;
    let filename = expected
        .and_then(|r| r.path.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| note.filename());
    Ok(Step {
        verify_only: false,
        remove: false,
        checkout: lane_context(lane)?,
        lane_identity: lane.dir.identity().map_err(note_access::note_error)?,
        id: note.id.clone(),
        filename,
        expected_revision: expected.map(|r| r.read_ref.revision),
        expected_hash: expected.map(|r| r.read_ref.content_hash.clone()),
        intended_hash: crate::notes::content_hash(&bytes),
    })
}
pub fn step_id(operation: &str, index: usize) -> String {
    format!("{operation}:step:{index}")
}
pub fn expected_ref(read: &NoteRead, step: &Step) -> Result<NoteReadRef, MemoryProtocolError> {
    if step.expected_revision != Some(read.note.revision)
        || step.expected_hash.as_deref() != Some(&read.read_ref.content_hash)
    {
        return Err(MemoryProtocolError::Conflict(
            "The memory changed while this operation was pending".into(),
        ));
    }
    Ok(read.read_ref.clone())
}

pub fn prepare_remove(
    store: &NoteStore,
    operation: &str,
    index: usize,
    lane: &Lane,
    current: &NoteRead,
) -> Result<Step, MemoryProtocolError> {
    store
        .recovery_spool()
        .prepare(&step_id(operation, index), b"", None)
        .map_err(note_access::note_error)?;
    Ok(Step {
        verify_only: false,
        remove: true,
        checkout: lane_context(lane)?,
        lane_identity: lane.dir.identity().map_err(note_access::note_error)?,
        id: current.note.id.clone(),
        filename: current
            .path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        expected_revision: Some(current.note.revision),
        expected_hash: Some(current.read_ref.content_hash.clone()),
        intended_hash: crate::notes::content_hash(b""),
    })
}

pub fn prepare_verify(lane: &Lane, current: &NoteRead) -> Result<Step, MemoryProtocolError> {
    Ok(Step {
        verify_only: true,
        remove: false,
        checkout: lane_context(lane)?,
        lane_identity: lane.dir.identity().map_err(note_access::note_error)?,
        id: current.note.id.clone(),
        filename: current
            .path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        expected_revision: Some(current.note.revision),
        expected_hash: Some(current.read_ref.content_hash.clone()),
        intended_hash: current.read_ref.content_hash.clone(),
    })
}
