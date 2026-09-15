use super::types::{
    AdmissionPhase, AdmissionRecord, PlanSettlementIdentity, ReviewScope, RunRecord,
};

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
    let organization_id: Option<String> = row.get(8)?;
    let plan_revision_id: Option<String> = row.get(9)?;
    let harness_id: Option<String> = row.get(10)?;
    let model_id: Option<String> = row.get(11)?;
    let remote_admission_started: i64 = row.get(12)?;
    let domain_admitted: i64 = row.get(13)?;
    let stop_requested: i64 = row.get(14)?;
    // All four or none. A partial identity cannot settle anything, and treating
    // it as usable would send the service a request it must reject.
    let settlement = match (organization_id, plan_revision_id, harness_id, model_id) {
        (Some(organization_id), Some(plan_revision_id), Some(harness_id), Some(model_id)) => {
            Some(PlanSettlementIdentity {
                organization_id,
                plan_revision_id,
                harness_id,
                model_id,
            })
        }
        _ => None,
    };
    Ok(RunRecord {
        run_id: row.get(0)?,
        batch_id: row.get(1)?,
        user_id: row.get(2)?,
        scope: scope_from_str(&scope),
        scope_id: row.get(4)?,
        reviewer_order: row.get(5)?,
        output_path_relative: row.get(6)?,
        process_epoch: row.get(7)?,
        remote_admission_started: remote_admission_started != 0,
        domain_admitted: domain_admitted != 0,
        stop_requested: stop_requested != 0,
        settlement,
    })
}

/// The column is constrained to two values, so an unknown one cannot exist. If
/// a future migration ever adds a third, treating it as `plan` would silently
/// settle it against the wrong store, so the safer default is the domain whose
/// cleanup touches no repository: workspace resources are removed by epoch, and
/// a plan row that is merely re-queried costs one authenticated read.
fn scope_from_str(value: &str) -> ReviewScope {
    match value {
        "workspace" => ReviewScope::Workspace,
        _ => ReviewScope::Plan,
    }
}
