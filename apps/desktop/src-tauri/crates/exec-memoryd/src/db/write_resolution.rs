//! Deliberate resolution keeps current files and preserves interrupted versions.
use super::{
    note_access,
    note_runtime::internal,
    write_operation_model::{step_id, Intent},
    write_resolution_snapshot::{snapshot, token},
};
use exec_memory_protocol::{
    Actor, EventAction, MemoryProtocolError, MemoryRecoveryConflict, NoteReadRef, Via,
};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

pub fn list(
    conn: &Connection,
    reference: &NoteReadRef,
) -> Result<Vec<MemoryRecoveryConflict>, MemoryProtocolError> {
    let (store, lane, current) = note_access::pinned(conn, reference)?;
    let context = super::write_operation_model::lane_context(&lane)?;
    let mut stmt = conn.prepare("SELECT operation_id,intent_json FROM memory_write_operations WHERE state='conflict' ORDER BY created_at,operation_id").map_err(internal)?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(internal)?;
    let mut conflicts = vec![];
    for row in rows {
        let (operation, json) = row.map_err(internal)?;
        let intent: Intent = serde_json::from_str(&json).map_err(internal)?;
        if !intent
            .steps
            .iter()
            .any(|s| s.id == current.note.id && s.checkout == context)
        {
            continue;
        }
        let (targets, resolution_token) = match snapshot(&store, &operation, &intent) {
            Ok(snapshot) => {
                let resolution_token = token(&operation, &intent, &snapshot)?;
                (snapshot.targets, Some(resolution_token))
            }
            // Only file/payload checks run inside snapshot; SQL and runtime
            // configuration errors above propagate instead of hiding a conflict.
            Err(_) => (vec![], None),
        };
        conflicts.push(MemoryRecoveryConflict {
            operation_id: operation,
            resolution_token,
            targets,
        });
        if conflicts.len() == 8 {
            break;
        }
    }
    Ok(conflicts)
}

pub fn keep_current(
    conn: &Connection,
    operation: &str,
    resolution_token: &str,
    reference: &NoteReadRef,
) -> Result<(), MemoryProtocolError> {
    let (store, anchor_lane, anchor) = note_access::pinned(conn, reference)?;
    let context = super::write_operation_model::lane_context(&anchor_lane)?;
    let saved: Option<(String, String, Option<String>)> = conn.query_row(
        "SELECT intent_json,state,result_json FROM memory_write_operations WHERE operation_id=?1",
        [operation], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().map_err(internal)?;
    let (json, state, result) = saved
        .ok_or_else(|| MemoryProtocolError::NotFound("Interrupted change not found".into()))?;
    let intent: Intent = serde_json::from_str(&json).map_err(internal)?;
    if !intent
        .steps
        .iter()
        .any(|s| s.id == anchor.note.id && s.checkout == context)
    {
        return Err(MemoryProtocolError::Unauthorized(
            "The interrupted change affects another memory".into(),
        ));
    }
    if state == "resolved" {
        let previous: serde_json::Value =
            serde_json::from_str(result.as_deref().unwrap_or("null")).map_err(internal)?;
        if previous["resolution_token"].as_str() == Some(resolution_token) {
            return Ok(());
        }
    }
    if state != "conflict" {
        return Err(conflict("This change is no longer awaiting resolution"));
    }
    let checked = snapshot(&store, operation, &intent)?;
    if token(operation, &intent, &checked)? != resolution_token {
        return Err(conflict(
            "An affected memory changed. Read the current files again before resolving",
        ));
    }
    // Every checked version and intended payload survives a crash before the SQL decision.
    for (index, step) in intent.steps.iter().enumerate() {
        if !step.verify_only {
            let stage = step_id(operation, index);
            store
                .recovery_spool()
                .preserve_resolution(&stage, checked.bytes[index].as_deref())
                .map_err(note_access::note_error)?;
            store
                .recovery_spool()
                .review_conflict(&stage)
                .map_err(note_access::note_error)?;
        }
    }
    // External editors do not share the SQL lock. Recheck all bytes after durable preservation.
    let latest = snapshot(&store, operation, &intent)?;
    if token(operation, &intent, &latest)? != resolution_token {
        return Err(conflict(
            "An affected memory changed while the resolution was being checked",
        ));
    }
    for lane in &latest.lanes {
        store.rebuild_index(lane).map_err(note_access::note_error)?;
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(internal)?;
    let changed = tx.execute("UPDATE memory_write_operations SET state='resolved',result_json=?1,updated_at=?2 WHERE operation_id=?3 AND state='conflict'",
        params![serde_json::json!({"resolution":"kept_current", "resolution_token":resolution_token}).to_string(), chrono::Utc::now().timestamp(), operation]).map_err(internal)?;
    if changed != 1 {
        return Err(conflict("The interrupted change was resolved elsewhere"));
    }
    super::queries_events::insert_audit(
        &tx,
        &intent.result_id,
        &format!("resolve:{operation}"),
        EventAction::RecoveryResolved,
        &Actor::user(),
        Via::Ui,
        Some(
            &serde_json::json!({"interrupted_operation_id": operation, "resolution":"kept_current"}),
        ),
    )?;
    tx.commit().map_err(internal)
}
fn conflict(message: &str) -> MemoryProtocolError {
    MemoryProtocolError::Conflict(message.into())
}
