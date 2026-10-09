//! An intake retry returns the existing operation outcome before looking for a duplicate.
use exec_memory_protocol::{EventAction, IntakeStep, MemoryProtocolError, RememberOutcome};
use rusqlite::Connection;

pub(super) fn resume(
    conn: &Connection,
    operation: &str,
    hash: &str,
) -> Result<Option<IntakeStep>, MemoryProtocolError> {
    let Some(memory) = crate::db::write_operations::require_request(conn, operation, hash)? else {
        return Ok(None);
    };
    let (kind, json): (String, String) = conn
        .query_row(
            "SELECT kind,intent_json FROM memory_write_operations WHERE operation_id=?1",
            [operation],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(crate::db::note_runtime::internal)?;
    let intent: crate::db::write_operations::Intent =
        serde_json::from_str(&json).map_err(crate::db::note_runtime::internal)?;
    let outcome = match kind.as_str() {
        "create" => RememberOutcome::Created { memory },
        "append" => {
            let (_, _, read) = crate::db::note_access::pinned(
                conn,
                memory.read_ref.as_ref().ok_or_else(|| {
                    MemoryProtocolError::Internal("Missing memory reference".into())
                })?,
            )?;
            let added_lines = read
                .note
                .revisions
                .first()
                .and_then(|r| r.note.as_deref())
                .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok())
                .and_then(|value| serde_json::from_value(value["added_lines"].clone()).ok())
                .unwrap_or_default();
            RememberOutcome::Extended {
                memory,
                added_lines,
            }
        }
        "replace" => RememberOutcome::Replaced {
            old_memory_id: intent
                .steps
                .iter()
                .find(|s| s.id != memory.id)
                .map(|s| s.id.clone())
                .unwrap_or_default(),
            new_memory: memory,
        },
        "status" if memory.status == exec_memory_protocol::MemoryStatus::Archived => {
            RememberOutcome::Archived { memory }
        }
        "status" => RememberOutcome::Restored { memory },
        "audit"
            if intent
                .effects
                .audit
                .as_ref()
                .is_some_and(|a| a.action == EventAction::BlockedAttempt) =>
        {
            RememberOutcome::BlockedArchived {
                memory_id: memory.id,
                archived_at: memory.archived_at.unwrap_or(memory.updated_at),
            }
        }
        "audit" => RememberOutcome::Confirmed {
            memory_id: memory.id,
        },
        _ => {
            return Err(MemoryProtocolError::Conflict(
                "This operation identifier belongs to another memory action".into(),
            ))
        }
    };
    Ok(Some(super::done(outcome)))
}
