use super::types::{AdmissionPhase, AdmissionRecord, ReviewScope, RunRecord};

pub fn admission_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AdmissionRecord> {
    let scope: String = row.get(2)?;
    let phase: String = row.get(4)?;
    Ok(AdmissionRecord {
        operation_id: row.get(0)?,
        requested_batch_id: row.get(1)?,
        scope: scope_from_str(&scope),
        scope_id: row.get(3)?,
        phase: AdmissionPhase::parse(&phase).unwrap_or(AdmissionPhase::Requested),
        reason_code: row.get(5)?,
    })
}

pub fn run_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<RunRecord> {
    let scope: String = row.get(3)?;
    Ok(RunRecord {
        run_id: row.get(0)?,
        batch_id: row.get(1)?,
        user_id: row.get(2)?,
        scope: scope_from_str(&scope),
        scope_id: row.get(4)?,
        reviewer_order: row.get(5)?,
        output_path_relative: row.get(6)?,
        process_epoch: row.get(7)?,
    })
}

fn scope_from_str(value: &str) -> ReviewScope {
    let _ = value;
    ReviewScope::Workspace
}
