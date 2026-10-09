//! Only an explicit retry may resume a conflict, after every target is checked.
use super::write_operation_model::{step_id, Intent, Step};
use super::{note_access, note_runtime::internal};
use crate::notes::{Lane, NoteError, NoteStore};
use exec_memory_protocol::MemoryProtocolError;
use rusqlite::{params, Connection};

pub(super) fn resume_conflict(
    conn: &Connection,
    operation: &str,
    intent: &Intent,
) -> Result<(), MemoryProtocolError> {
    let state: String = conn
        .query_row(
            "SELECT state FROM memory_write_operations WHERE operation_id=?1",
            [operation],
            |row| row.get(0),
        )
        .map_err(internal)?;
    if state != "conflict" {
        if state == "resolved" {
            return Err(conflict(
                "This interrupted change was resolved by keeping the current files",
            ));
        }
        return Ok(());
    }
    if let Some(candidate) = &intent.effects.candidate_id {
        let pending: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM memory_candidates WHERE id=?1 AND status='pending')",
                [candidate],
                |row| row.get(0),
            )
            .map_err(internal)?;
        if !pending {
            return Err(conflict("The candidate is no longer pending"));
        }
    }
    let store = note_access::store(conn)?;
    // Do not clear any capture/conflict marker until every directory and file is proven.
    for (index, step) in intent.steps.iter().enumerate() {
        let lane = if let Some(context) = &step.checkout {
            note_access::checkout_lane(&store, context)?
        } else {
            store.personal_lane().map_err(note_access::note_error)?
        };
        if lane.dir.identity().map_err(note_access::note_error)? != step.lane_identity {
            return Err(conflict("The pending memory directory changed"));
        }
        if !step.verify_only {
            let bytes = store
                .recovery_spool()
                .read_intended(&step_id(operation, index))
                .map_err(note_access::note_error)?;
            if crate::notes::content_hash(&bytes) != step.intended_hash {
                return Err(conflict("The protected recovery payload changed"));
            }
        }
        validate_target(&store, &lane, step)?;
    }
    for (index, step) in intent.steps.iter().enumerate() {
        if step.verify_only {
            continue;
        }
        store
            .recovery_spool()
            .review_conflict(&step_id(operation, index))
            .map_err(note_access::note_error)?;
    }
    // Replaying from the first step safely handles restored earlier stages as well.
    conn.execute(
        "UPDATE memory_write_operations SET state='prepared',stage=0,result_json=NULL,updated_at=?1 WHERE operation_id=?2 AND state='conflict'",
        params![chrono::Utc::now().timestamp(),operation],
    ).map_err(internal)?;
    Ok(())
}

fn validate_target(store: &NoteStore, lane: &Lane, step: &Step) -> Result<(), MemoryProtocolError> {
    let catalog = store.catalog(lane).map_err(note_access::note_error)?;
    if !catalog.complete {
        return Err(conflict("The recovery catalog is incomplete"));
    }
    match store.read_path(lane, &step.filename) {
        Ok(read) => {
            if read.note.id != step.id {
                return Err(conflict("The recovery target changed"));
            }
            let expected = step.expected_revision == Some(read.note.revision)
                && step.expected_hash.as_deref() == Some(&read.read_ref.content_hash);
            let intended = !step.remove && read.read_ref.content_hash == step.intended_hash;
            if !expected && !intended {
                return Err(conflict("The memory still has different bytes"));
            }
        }
        Err(NoteError::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            // A removed source or a new target may be absent, but not hidden at another name.
            if (!step.remove && step.expected_hash.is_some())
                || catalog.entries.iter().any(|entry| entry.note.id == step.id)
            {
                return Err(conflict(
                    "The checked recovery target is missing or renamed",
                ));
            }
        }
        Err(error) => return Err(note_access::note_error(error)),
    }
    Ok(())
}
fn conflict(reason: &str) -> MemoryProtocolError {
    MemoryProtocolError::Conflict(reason.into())
}
