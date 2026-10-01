//! Binds each curation result to the particular leased step that issued it.

use chrono::Utc;
use exec_memory_protocol::{errors::MemoryProtocolError, Stage, StageResult};
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;

struct LeaseState {
    status: String,
    stage: Option<String>,
    expiry: Option<i64>,
    token: Option<String>,
}

pub fn issue(conn: &Connection, job_id: &str) -> Result<String, MemoryProtocolError> {
    let token = Uuid::new_v4().to_string();
    let changed = conn
        .execute(
            "UPDATE sync_queue SET report_token = ?1 WHERE id = ?2
             AND work_kind = 'curate_trajectory' AND status = 'running' AND lease_owner = 'curation'",
            params![token, job_id],
        )
        .map_err(internal)?;
    if changed != 1 {
        return Err(MemoryProtocolError::InvalidRequest(
            "Curation step is no longer running".into(),
        ));
    }
    Ok(token)
}

pub fn validate(
    conn: &Connection,
    job_id: &str,
    stage: Stage,
    token: &str,
    result: &StageResult,
) -> Result<(), MemoryProtocolError> {
    let row: Option<LeaseState> = conn
        .query_row(
            "SELECT status, stage, lease_expiry, report_token FROM sync_queue
             WHERE id = ?1 AND work_kind = 'curate_trajectory' AND lease_owner = 'curation'",
            [job_id],
            |row| {
                Ok(LeaseState {
                    status: row.get(0)?,
                    stage: row.get(1)?,
                    expiry: row.get(2)?,
                    token: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(internal)?;
    let valid_stage = match (stage, result) {
        (Stage::L1, StageResult::Judge(_)) => row.as_ref().is_some_and(|row| row.stage.is_none()),
        (Stage::L2, StageResult::Judge(_)) => row
            .as_ref()
            .is_some_and(|row| row.stage.as_deref() == Some("l2")),
        (Stage::L4, StageResult::Write(_)) => row
            .as_ref()
            .is_some_and(|row| row.stage.as_deref() == Some("l4")),
        _ => false,
    };
    let valid_lease = row.as_ref().is_some_and(|row| {
        row.status == "running"
            && row
                .expiry
                .is_some_and(|expiry| expiry > Utc::now().timestamp())
            && row.token.as_deref() == Some(token)
    });
    if !valid_stage || !valid_lease {
        return Err(MemoryProtocolError::InvalidRequest(
            "Curation report is stale or does not match its lease".into(),
        ));
    }
    Ok(())
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
