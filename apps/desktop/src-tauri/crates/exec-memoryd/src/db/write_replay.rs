//! Advance durable note publication stages and commit runtime effects.
use super::write_operation_model::{expected_ref, step_id, Intent};
use super::write_replay_checks::{
    changed_file, rebuild_affected_indexes, require_absent, verify_publications,
};
use super::{note_access, note_runtime::internal, queries_events};
use exec_memory_protocol::MemoryProtocolError;
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
pub(super) fn replay(conn: &Connection, operation: &str) -> Result<(), MemoryProtocolError> {
    let (json, stage, state): (String, usize, String) = conn
        .query_row(
            "SELECT intent_json,stage,state FROM memory_write_operations WHERE operation_id=?1",
            [operation],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(internal)?;
    if state == "completed" {
        return cleanup(conn, operation);
    }
    if state == "conflict" {
        return Err(MemoryProtocolError::Conflict(
            "A pending memory operation needs conflict recovery".into(),
        ));
    }
    if state == "resolved" {
        return Err(MemoryProtocolError::Conflict(
            "This interrupted change was resolved by keeping the current files".into(),
        ));
    }
    let intent: Intent = serde_json::from_str(&json).map_err(internal)?;
    let store = note_access::store(conn)?;
    for (index, step) in intent.steps.iter().enumerate().skip(stage) {
        let lane = if let Some(context) = &step.checkout {
            note_access::checkout_lane(&store, context)?
        } else {
            store.personal_lane().map_err(note_access::note_error)?
        };
        if lane.dir.identity().map_err(note_access::note_error)? != step.lane_identity {
            return Err(MemoryProtocolError::Conflict(
                "The pending memory directory changed".into(),
            ));
        }
        if step.verify_only {
            let current = store
                .read_path(&lane, &step.filename)
                .map_err(note_access::note_error)?;
            if current.note.id != step.id {
                return Err(MemoryProtocolError::Conflict(
                    "The audit target changed".into(),
                ));
            }
            expected_ref(&current, step)?;
            conn.execute(
                "UPDATE memory_write_operations SET stage=?1,updated_at=?2 WHERE operation_id=?3",
                params![index + 1, chrono::Utc::now().timestamp(), operation],
            )
            .map_err(internal)?;
            continue;
        }
        store
            .recovery_spool()
            .reconcile_capture(&step_id(operation, index))
            .map_err(note_access::note_error)?;
        if step.remove {
            match store.read_path(&lane, &step.filename) {
                Ok(read) => {
                    if read.note.id != step.id {
                        return Err(changed_file());
                    }
                    let reference = expected_ref(&read, step)?;
                    store
                        .remove_with_operation(&lane, &reference, &step_id(operation, index))
                        .map_err(note_access::note_error)?;
                }
                Err(crate::notes::NoteError::Io(error))
                    if error.kind() == std::io::ErrorKind::NotFound =>
                {
                    require_absent(&store, &lane, step)?
                }
                Err(_) => return Err(changed_file()),
            }
            conn.execute(
                "UPDATE memory_write_operations SET stage=?1,updated_at=?2 WHERE operation_id=?3",
                params![index + 1, chrono::Utc::now().timestamp(), operation],
            )
            .map_err(internal)?;
            continue;
        }
        let payload = store
            .recovery_spool()
            .read_intended(&step_id(operation, index))
            .map_err(note_access::note_error)?;
        if crate::notes::content_hash(&payload) != step.intended_hash {
            return Err(internal("Memory recovery payload changed"));
        }
        let note = crate::notes::parse(&payload, &step.filename, lane.scope())
            .map_err(note_access::note_error)?;
        if note.id != step.id {
            return Err(internal("Memory recovery target changed"));
        }
        let current = store.read_path(&lane, &step.filename);
        let already = current
            .as_ref()
            .is_ok_and(|read| read.read_ref.content_hash == step.intended_hash);
        if !already {
            let reference = match current {
                Ok(read) if read.note.id == step.id => Some(expected_ref(&read, step)?),
                Err(crate::notes::NoteError::Io(error))
                    if error.kind() == std::io::ErrorKind::NotFound
                        && step.expected_hash.is_none() =>
                {
                    require_absent(&store, &lane, step)?;
                    None
                }
                _ => return Err(changed_file()),
            };
            store
                .publish_with_operation(
                    &lane,
                    &note,
                    reference.as_ref(),
                    &step_id(operation, index),
                )
                .map_err(note_access::note_error)?;
        }
        conn.execute(
            "UPDATE memory_write_operations SET stage=?1,updated_at=?2 WHERE operation_id=?3",
            params![index + 1, chrono::Utc::now().timestamp(), operation],
        )
        .map_err(internal)?;
    }
    verify_publications(&store, &intent, operation)?;
    rebuild_affected_indexes(&store, &intent)?;
    verify_publications(&store, &intent, operation)?;
    let tx = begin_effects(conn)?;
    let exists: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM memory_operation_receipts WHERE operation_id=?1)",
            [operation],
            |r| r.get(0),
        )
        .map_err(internal)?;
    if !exists {
        let effects = &intent.effects;
        if let Some(candidate) = &effects.candidate_id {
            let changed = tx
                .execute(
                    "UPDATE memory_candidates
                     SET status='approved',reviewed_at=?1,relation=?2,target_memory_id=?3
                     WHERE id=?4 AND status='pending'",
                    params![
                        chrono::Utc::now().timestamp(),
                        effects.relation,
                        effects.target_id,
                        candidate
                    ],
                )
                .map_err(internal)?;
            if changed != 1 {
                return Err(MemoryProtocolError::Conflict(
                    "This candidate is no longer pending".into(),
                ));
            }
            tx.execute(
                "UPDATE memory_evidence SET memory_id=?1 WHERE candidate_id=?2",
                params![intent.result_id, candidate],
            )
            .map_err(internal)?;
        }
        if let Some(audit) = &effects.audit {
            if audit.action == exec_memory_protocol::EventAction::Confirmed {
                tx.execute(
                    "INSERT INTO memory_usage(memory_id,confirmed_count) VALUES(?1,1)
                     ON CONFLICT(memory_id) DO UPDATE SET confirmed_count=confirmed_count+1",
                    [&intent.result_id],
                )
                .map_err(internal)?;
            }
            queries_events::insert_audit(
                &tx,
                &intent.result_id,
                operation,
                audit.action,
                &audit.actor,
                audit.via,
                audit.detail.as_ref(),
            )?;
        }
        let selected = intent
            .steps
            .iter()
            .find(|s| !s.remove && s.id == intent.result_id)
            .ok_or_else(|| internal("Missing pinned operation result"))?;
        let result = serde_json::json!({
            "memory_id": intent.result_id,
            "checkout": selected.checkout,
            "filename": selected.filename,
            "content_hash": selected.intended_hash,
            "lane_identity": selected.lane_identity,
        })
        .to_string();
        let now = chrono::Utc::now().timestamp();
        tx.execute(
            "INSERT INTO memory_operation_receipts(operation_id,result_json,completed_at)
             VALUES(?1,?2,?3)",
            params![operation, result, now],
        )
        .map_err(internal)?;
        tx.execute(
            "UPDATE memory_write_operations SET state='completed',result_json=?1,updated_at=?2
             WHERE operation_id=?3",
            params![result, now, operation],
        )
        .map_err(internal)?;
    }
    tx.commit().map_err(internal)?;
    cleanup(conn, operation)
}

/// Takes the write lock up front. A deferred read-then-write upgrade can fail at once with
/// SQLITE_BUSY_SNAPSHOT when Exec writes the shared exec.db concurrently.
fn begin_effects(conn: &Connection) -> Result<Transaction<'_>, MemoryProtocolError> {
    Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(internal)
}

pub(super) fn cleanup(conn: &Connection, operation: &str) -> Result<(), MemoryProtocolError> {
    let json: String = conn
        .query_row(
            "SELECT intent_json FROM memory_write_operations WHERE operation_id=?1",
            [operation],
            |r| r.get(0),
        )
        .map_err(internal)?;
    let intent: Intent = serde_json::from_str(&json).map_err(internal)?;
    let store = note_access::store(conn)?;
    for (index, step) in intent.steps.iter().enumerate() {
        if step.verify_only {
            continue;
        }
        store
            .complete_operation(&step_id(operation, index))
            .map_err(note_access::note_error)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "write_replay_tests.rs"]
mod tests;
