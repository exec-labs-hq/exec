//! Check all durable targets without changing note bytes or SQL effects.
use super::{
    note_access,
    note_runtime::internal,
    write_operation_model::{step_id, Intent},
};
use crate::notes::{Lane, NoteError, NoteStore};
use exec_memory_protocol::{MemoryProtocolError, MemoryRecoveryTarget};

pub(super) struct Snapshot {
    pub targets: Vec<MemoryRecoveryTarget>,
    pub bytes: Vec<Option<Vec<u8>>>,
    pub hashes: Vec<Option<String>>,
    pub lanes: Vec<Lane>,
}

pub(super) fn snapshot(
    store: &NoteStore,
    operation: &str,
    intent: &Intent,
) -> Result<Snapshot, MemoryProtocolError> {
    if intent.steps.is_empty() || intent.steps.len() > 4 {
        return Err(conflict(
            "This interrupted change cannot be reviewed safely",
        ));
    }
    let mut snapshot = Snapshot {
        targets: vec![],
        bytes: vec![],
        hashes: vec![],
        lanes: vec![],
    };
    for (index, step) in intent.steps.iter().enumerate() {
        let lane = if let Some(context) = &step.checkout {
            note_access::checkout_lane(store, context)?
        } else {
            store.personal_lane().map_err(note_access::note_error)?
        };
        if lane.dir.identity().map_err(note_access::note_error)? != step.lane_identity {
            return Err(conflict("The affected memory directory changed"));
        }
        let catalog = store.catalog(&lane).map_err(note_access::note_error)?;
        if !catalog.complete
            || catalog
                .entries
                .iter()
                .any(|e| e.note.id == step.id && e.path != lane.path().join(&step.filename))
        {
            return Err(conflict("An affected memory is missing or renamed"));
        }
        let bytes = match lane.dir.read(&step.filename, 4 * 1024 * 1024) {
            Ok(bytes) => Some(bytes),
            Err(NoteError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(note_access::note_error(error)),
        };
        let current = bytes
            .as_ref()
            .map(|b| crate::notes::parse(b, &step.filename, lane.scope()))
            .transpose()
            .map_err(note_access::note_error)?;
        if current.as_ref().is_some_and(|n| n.id != step.id) {
            return Err(conflict("An affected file now contains another memory"));
        }
        let intended = if step.verify_only || step.remove {
            None
        } else {
            let payload = store
                .recovery_spool()
                .read_intended(&step_id(operation, index))
                .map_err(note_access::note_error)?;
            if crate::notes::content_hash(&payload) != step.intended_hash {
                return Err(conflict("The protected interrupted draft changed"));
            }
            let note = crate::notes::parse(&payload, &step.filename, lane.scope())
                .map_err(note_access::note_error)?;
            if note.id != step.id {
                return Err(conflict(
                    "The protected interrupted draft names another memory",
                ));
            }
            Some(note)
        };
        let title = current
            .as_ref()
            .or(intended.as_ref())
            .map_or("Missing memory", |n| n.title.as_str());
        let current_body = current.as_ref().map(|n| preview(&n.body));
        let intended_body = intended.as_ref().map(|n| preview(&n.body));
        snapshot.targets.push(MemoryRecoveryTarget {
            scope_kind: lane.scope().kind(),
            scope_id: step.checkout.as_ref().map(|c| c.project_id.clone()),
            title: title.to_string(),
            remove: step.remove,
            preview_truncated: current_body.as_ref().is_some_and(|(_, t)| *t)
                || intended_body.as_ref().is_some_and(|(_, t)| *t),
            current_body: current_body.map(|(s, _)| s),
            intended_body: intended_body.map(|(s, _)| s),
        });
        snapshot
            .hashes
            .push(bytes.as_ref().map(|b| crate::notes::content_hash(b)));
        snapshot.bytes.push(bytes);
        snapshot.lanes.push(lane);
    }
    Ok(snapshot)
}

fn preview(body: &str) -> (String, bool) {
    let mut chars = body.chars();
    let text = chars.by_ref().take(8000).collect();
    (text, chars.next().is_some())
}
pub(super) fn token(
    operation: &str,
    intent: &Intent,
    snapshot: &Snapshot,
) -> Result<String, MemoryProtocolError> {
    let bytes = serde_json::to_vec(&(operation, &intent.request_hash, &snapshot.hashes))
        .map_err(internal)?;
    Ok(crate::notes::content_hash(&bytes))
}
fn conflict(message: &str) -> MemoryProtocolError {
    MemoryProtocolError::Conflict(message.into())
}
