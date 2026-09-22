use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};

use super::super::{db_error, Store};
use super::delivery::{
    supersede_current_report_in_transaction, upsert_outcome, OutcomeUpdate, ReportDisposition,
    ReportInput, ReportKind, ReportWrite, ResultSource, REPORT_MAX_SCALARS,
};
use super::mailbox::mailbox_insert_in_transaction;

impl Store {
    pub fn record_worker_report(
        &self,
        input: ReportInput<'_>,
        now_ms: i64,
    ) -> Result<ReportWrite, String> {
        validate(&input)?;
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let report = record_in_transaction(&transaction, &input, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(report)
    }
}

fn validate(input: &ReportInput<'_>) -> Result<(), String> {
    if input.worker_id.is_empty() || input.generation < 1 || input.request_id.is_empty() {
        return Err("That report is incomplete.".to_string());
    }
    if input.request_id.chars().count() > 256 || input.summary.chars().count() > REPORT_MAX_SCALARS
    {
        return Err("That report is too large.".to_string());
    }
    if input.summary.trim().is_empty() {
        return Err("That report is invalid.".to_string());
    }
    validate_artifacts(input.artifacts_json)
}

fn validate_artifacts(artifacts_json: &str) -> Result<(), String> {
    const MAX_ARTIFACTS: usize = 32;
    const MAX_ARTIFACT_SCALARS: usize = 2_000;
    const MAX_ARTIFACTS_JSON_BYTES: usize = 16 * 1024;

    if artifacts_json.len() > MAX_ARTIFACTS_JSON_BYTES {
        return Err("That report artifact list is too large.".to_string());
    }
    let artifacts: Vec<String> = serde_json::from_str(artifacts_json)
        .map_err(|_| "That report artifact list is invalid.".to_string())?;
    if artifacts.len() > MAX_ARTIFACTS
        || artifacts.iter().any(|artifact| {
            artifact.trim().is_empty() || artifact.chars().count() > MAX_ARTIFACT_SCALARS
        })
    {
        return Err("That report artifact list is invalid.".to_string());
    }
    Ok(())
}

fn record_in_transaction(
    transaction: &Transaction<'_>,
    input: &ReportInput<'_>,
    now_ms: i64,
) -> Result<ReportWrite, String> {
    let digest = digest(input);
    let existing: Option<(String, i64, String)> = transaction
        .query_row(
            "SELECT report_id,revision,input_digest FROM orchestration_worker_reports
         WHERE worker_id=?1 AND generation=?2 AND request_id=?3",
            params![input.worker_id, input.generation, input.request_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(db_error)?;
    if let Some((report_id, revision, recorded_digest)) = existing {
        return (recorded_digest == digest)
            .then_some(ReportWrite {
                report_id,
                revision,
                disposition: ReportDisposition::Replayed,
            })
            .ok_or_else(|| "That report request id was reused with different input.".to_string());
    }
    if input.kind == ReportKind::Progress
        && has_current_final(transaction, input.worker_id, input.generation)?
    {
        return Err("A final report already exists for this worker attempt.".to_string());
    }
    let superseded = supersede_current_report_in_transaction(
        transaction,
        input.worker_id,
        input.generation,
        now_ms,
    )?;
    let revision: i64 = transaction.query_row(
        "SELECT COALESCE(MAX(revision),0)+1 FROM orchestration_worker_reports WHERE worker_id=?1 AND generation=?2",
        params![input.worker_id, input.generation], |row| row.get(0),
    ).map_err(db_error)?;
    let report_id = format!("report_{}", uuid::Uuid::new_v4());
    transaction.execute(
        "INSERT INTO orchestration_worker_reports(report_id,worker_id,generation,revision,state,source,kind,summary,artifacts_json,request_id,input_digest,created_at_ms)
         VALUES(?1,?2,?3,?4,'current','explicit',?5,?6,?7,?8,?9,?10)",
        params![report_id, input.worker_id, input.generation, revision, input.kind.as_str(), input.summary, input.artifacts_json, input.request_id, digest, now_ms],
    ).map_err(db_error)?;
    mailbox_insert_in_transaction(
        transaction,
        input.worker_id,
        input.generation,
        "report",
        input.summary,
        &report_id,
        now_ms,
    )?;
    upsert_outcome(
        transaction,
        input.worker_id,
        input.generation,
        OutcomeUpdate {
            source: ResultSource::Explicit,
            report_id: Some(&report_id),
            revision: Some(revision),
            reason: None,
        },
        now_ms,
    )?;
    Ok(ReportWrite {
        report_id,
        revision,
        disposition: if superseded {
            ReportDisposition::Superseded
        } else {
            ReportDisposition::Created
        },
    })
}

fn has_current_final(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
) -> Result<bool, String> {
    transaction
        .query_row(
            "SELECT 1 FROM orchestration_worker_reports WHERE worker_id=?1 AND generation=?2
         AND state='current' AND source='explicit' AND kind='final'",
            params![worker_id, generation],
            |_| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
        .map_err(db_error)
}

fn digest(input: &ReportInput<'_>) -> String {
    let payload = serde_json::json!({ "summary": input.summary, "kind": input.kind.as_str(), "artifacts": input.artifacts_json });
    format!("{:x}", Sha256::digest(payload.to_string().as_bytes()))
}
