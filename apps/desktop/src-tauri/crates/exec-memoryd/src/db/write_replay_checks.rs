//! Post-publication checks shared by operation replay.
use super::note_access;
use super::write_operation_model::{step_id, Intent};
use exec_memory_protocol::MemoryProtocolError;

// A crash can commit note bytes but interrupt the derived index before the stage is saved.
pub(super) fn rebuild_affected_indexes(
    store: &crate::notes::NoteStore,
    intent: &Intent,
) -> Result<(), MemoryProtocolError> {
    let mut rebuilt = std::collections::BTreeSet::new();
    for step in intent.steps.iter().filter(|step| !step.verify_only) {
        let lane = if let Some(context) = &step.checkout {
            note_access::checkout_lane(store, context)?
        } else {
            store.personal_lane().map_err(note_access::note_error)?
        };
        if lane.dir.identity().map_err(note_access::note_error)? != step.lane_identity {
            return Err(changed_file());
        }
        if rebuilt.insert(lane.path().to_owned()) {
            store
                .rebuild_index(&lane)
                .map_err(note_access::note_error)?;
        }
    }
    Ok(())
}

// A saved stage is progress metadata, not proof that an external editor kept those bytes.
pub(super) fn verify_publications(
    store: &crate::notes::NoteStore,
    intent: &Intent,
    operation: &str,
) -> Result<(), MemoryProtocolError> {
    for (index, step) in intent.steps.iter().enumerate() {
        let lane = if let Some(context) = &step.checkout {
            note_access::checkout_lane(store, context)?
        } else {
            store.personal_lane().map_err(note_access::note_error)?
        };
        if lane.dir.identity().map_err(note_access::note_error)? != step.lane_identity {
            return Err(changed_file());
        }
        if !step.verify_only {
            store
                .recovery_spool()
                .reconcile_capture(&step_id(operation, index))
                .map_err(note_access::note_error)?;
        }
        match store.read_path(&lane, &step.filename) {
            Ok(read)
                if !step.remove
                    && read.note.id == step.id
                    && read.read_ref.content_hash == step.intended_hash => {}
            Err(crate::notes::NoteError::Io(error))
                if error.kind() == std::io::ErrorKind::NotFound && step.remove =>
            {
                require_absent(store, &lane, step)?
            }
            _ => return Err(changed_file()),
        }
    }
    Ok(())
}
pub(super) fn require_absent(
    store: &crate::notes::NoteStore,
    lane: &crate::notes::Lane,
    step: &super::write_operation_model::Step,
) -> Result<(), MemoryProtocolError> {
    let catalog = store.catalog(lane).map_err(note_access::note_error)?;
    if !catalog.complete || catalog.entries.iter().any(|entry| entry.note.id == step.id) {
        return Err(changed_file());
    }
    Ok(())
}
pub(super) fn changed_file() -> MemoryProtocolError {
    MemoryProtocolError::Conflict("The pending memory file changed or became unreadable".into())
}
