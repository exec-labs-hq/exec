//! Replayable file publications followed by exactly-once runtime effects.
pub use super::write_operation_model::{prepare_step, Audit, Effects, Intent, Step};
use super::write_replay::replay;
use super::{note_access, note_runtime::internal};
use exec_memory_protocol::{MemoryProtocolError, MemoryRecord};
use rusqlite::{params, Connection, OptionalExtension};

pub fn execute(
    conn: &Connection,
    operation: &str,
    kind: &str,
    intent: Intent,
) -> Result<MemoryRecord, MemoryProtocolError> {
    if operation.is_empty() || operation.len() > 256 {
        return Err(MemoryProtocolError::InvalidRequest(
            "Invalid memory operation identifier".into(),
        ));
    }
    let saved: Option<String> = conn
        .query_row(
            "SELECT intent_json FROM memory_write_operations WHERE operation_id=?1",
            [operation],
            |r| r.get(0),
        )
        .optional()
        .map_err(internal)?;
    if let Some(json) = saved.as_ref() {
        let previous: Intent = serde_json::from_str(json).map_err(internal)?;
        if previous.request_hash != intent.request_hash {
            return Err(MemoryProtocolError::Conflict(
                "This operation identifier was already used for another request".into(),
            ));
        }
    }
    if saved.is_none() {
        let inserted = conn.execute(
            "INSERT INTO memory_write_operations(operation_id,kind,intent_json,created_at,updated_at)
             VALUES(?1,?2,?3,?4,?4)",
            params![
                operation,
                kind,
                serde_json::to_string(&intent).map_err(internal)?,
                chrono::Utc::now().timestamp()
            ],
        );
        if let Err(error) = inserted {
            // No file publication can precede this intent. Discard only these known uncommitted payloads.
            let store = note_access::store(conn)?;
            for (index, step) in intent.steps.iter().enumerate() {
                if !step.verify_only {
                    let stage = super::write_operation_model::step_id(operation, index);
                    store
                        .complete_operation(&stage)
                        .map_err(note_access::note_error)?;
                }
            }
            return Err(internal(error));
        }
    }
    if let Err(error) = replay(conn, operation) {
        record_conflict(conn, operation, &error)?;
        return Err(error);
    }
    let json: String = conn
        .query_row(
            "SELECT result_json FROM memory_operation_receipts WHERE operation_id=?1",
            [operation],
            |r| r.get(0),
        )
        .map_err(internal)?;
    resolve_receipt(conn, &json)
}

pub fn receipt(
    conn: &Connection,
    operation: &str,
) -> Result<Option<MemoryRecord>, MemoryProtocolError> {
    let json: Option<String> = conn
        .query_row(
            "SELECT result_json FROM memory_operation_receipts WHERE operation_id=?1",
            [operation],
            |r| r.get(0),
        )
        .optional()
        .map_err(internal)?;
    match json {
        None => Ok(None),
        Some(json) => resolve_receipt(conn, &json).map(Some),
    }
}

pub fn recover_pending(conn: &mut Connection) -> Result<(), MemoryProtocolError> {
    let ids = {
        let mut stmt = conn
            .prepare(
                "SELECT operation_id FROM memory_write_operations
                 WHERE state='prepared' ORDER BY created_at,operation_id",
            )
            .map_err(internal)?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(internal)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(internal)?
    };
    for id in ids {
        if let Err(error) = replay(conn, &id) {
            match error {
                // A saved checkout may be moved or replaced while Exec is closed. Its
                // files remain protected; unrelated operations must still recover.
                MemoryProtocolError::Unauthorized(reason) => {
                    record_conflict(conn, &id, &MemoryProtocolError::Conflict(reason))?;
                }
                MemoryProtocolError::Conflict(_) => record_conflict(conn, &id, &error)?,
                _ => return Err(error),
            }
        }
    }
    super::write_retention::prune_expired(conn)?;
    // Completed operations hold no recovery state. Their leftover payloads are not retained,
    // so pruning removes them without startup visiting every receipt ever written.
    let retained = {
        let mut stmt = conn
            .prepare(
                "SELECT operation_id,intent_json FROM memory_write_operations
                 WHERE state <> 'completed'",
            )
            .map_err(internal)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(internal)?;
        let mut stages = vec![];
        for row in rows {
            let (operation, json) = row.map_err(internal)?;
            let intent: Intent = serde_json::from_str(&json).map_err(internal)?;
            for (index, step) in intent.steps.iter().enumerate() {
                if step.verify_only {
                    continue;
                }
                stages.push(super::write_operation_model::step_id(&operation, index));
            }
        }
        stages
    };
    note_access::store(conn)?
        .recovery_spool()
        .prune_unreferenced(&retained)
        .map_err(note_access::note_error)?;
    Ok(())
}

fn resolve_receipt(conn: &Connection, json: &str) -> Result<MemoryRecord, MemoryProtocolError> {
    let value: serde_json::Value = serde_json::from_str(json).map_err(internal)?;
    let context: Option<exec_memory_protocol::CheckoutContext> =
        serde_json::from_value(value["checkout"].clone()).map_err(internal)?;
    let store = note_access::store(conn)?;
    let lane = if let Some(context) = &context {
        note_access::checkout_lane(&store, context)?
    } else {
        store.personal_lane().map_err(note_access::note_error)?
    };
    let identity: (u64, u64) =
        serde_json::from_value(value["lane_identity"].clone()).map_err(internal)?;
    if lane.dir.identity().map_err(note_access::note_error)? != identity {
        return Err(MemoryProtocolError::Conflict(
            "The completed memory directory changed".into(),
        ));
    }
    let filename = value["filename"]
        .as_str()
        .ok_or_else(|| internal("Invalid memory receipt filename"))?;
    let read = store
        .read_path(&lane, filename)
        .map_err(note_access::note_error)?;
    if value["memory_id"].as_str() != Some(&read.note.id)
        || value["content_hash"].as_str() != Some(&read.read_ref.content_hash)
    {
        return Err(MemoryProtocolError::Conflict(
            "The completed memory operation was changed later".into(),
        ));
    }
    note_access::record(conn, &read, context.map(|c| c.project_id))
}
fn record_conflict(
    conn: &Connection,
    operation: &str,
    error: &MemoryProtocolError,
) -> Result<(), MemoryProtocolError> {
    if matches!(error, MemoryProtocolError::Conflict(_)) {
        let detail = serde_json::json!({ "conflict": error.to_string() }).to_string();
        conn.execute(
            "UPDATE memory_write_operations SET state='conflict',result_json=?1,updated_at=?2
             WHERE operation_id=?3",
            params![detail, chrono::Utc::now().timestamp(), operation],
        )
        .map_err(internal)?;
    }
    Ok(())
}
pub fn assert_available(
    conn: &Connection,
    lane: &crate::notes::Lane,
    id: &str,
) -> Result<(), MemoryProtocolError> {
    let context = super::write_operation_model::lane_context(lane)?;
    let mut stmt = conn
        .prepare("SELECT intent_json FROM memory_write_operations WHERE state='conflict'")
        .map_err(internal)?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(internal)?;
    for row in rows {
        let intent: Intent = serde_json::from_str(&row.map_err(internal)?).map_err(internal)?;
        if intent
            .steps
            .iter()
            .any(|s| s.id == id && s.checkout == context)
        {
            return Err(MemoryProtocolError::Conflict(
                "This memory has an unresolved recovery conflict".into(),
            ));
        }
    }
    Ok(())
}

pub fn request_hash(value: &impl serde::Serialize) -> Result<String, MemoryProtocolError> {
    let bytes = serde_json::to_vec(value).map_err(internal)?;
    Ok(crate::notes::content_hash(&bytes))
}
pub fn require_request(
    conn: &Connection,
    operation: &str,
    hash: &str,
) -> Result<Option<MemoryRecord>, MemoryProtocolError> {
    let json: Option<String> = conn
        .query_row(
            "SELECT intent_json FROM memory_write_operations WHERE operation_id=?1",
            [operation],
            |r| r.get(0),
        )
        .optional()
        .map_err(internal)?;
    let Some(json) = json else {
        return Ok(None);
    };
    let intent: Intent = serde_json::from_str(&json).map_err(internal)?;
    if intent.request_hash != hash {
        return Err(MemoryProtocolError::Conflict(
            "This operation identifier was already used for another request".into(),
        ));
    }
    super::write_retry::resume_conflict(conn, operation, &intent)?;
    if let Err(error) = replay(conn, operation) {
        record_conflict(conn, operation, &error)?;
        return Err(error);
    }
    receipt(conn, operation)
}
