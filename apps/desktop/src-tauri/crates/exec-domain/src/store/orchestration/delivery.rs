use rusqlite::{params, OptionalExtension, Transaction};
use serde::Serialize;

use super::super::{db_error, Store};

pub const REPORT_MAX_SCALARS: usize = 6_000;
pub const FALLBACK_TRUNCATION_MARKER: &str = "[Captured final message truncated by Exec]";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ResultSource {
    Explicit,
    Fallback,
    TerminalReceipt,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReportKind {
    Progress,
    Final,
}

impl ReportKind {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "progress" => Ok(Self::Progress),
            "final" => Ok(Self::Final),
            _ => Err("That report kind is invalid.".to_string()),
        }
    }

    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Progress => "progress",
            Self::Final => "final",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReportInput<'a> {
    pub worker_id: &'a str,
    pub generation: i64,
    pub request_id: &'a str,
    pub summary: &'a str,
    pub kind: ReportKind,
    pub artifacts_json: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReportDisposition {
    Created,
    Replayed,
    Superseded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportWrite {
    pub report_id: String,
    pub revision: i64,
    pub disposition: ReportDisposition,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryStatus {
    pub result_source: ResultSource,
    pub current_report_id: Option<String>,
    pub current_report_revision: Option<i64>,
    pub current_report_kind: Option<ReportKind>,
    /// The durable report body. Mailbox entries are only delivery notices and
    /// have a smaller payload bound, so they cannot be this source of truth.
    pub current_report_summary: Option<String>,
}

pub(super) struct OutcomeUpdate<'a> {
    pub source: ResultSource,
    pub report_id: Option<&'a str>,
    pub revision: Option<i64>,
    pub reason: Option<&'a str>,
}

impl Store {
    pub fn worker_delivery_status(
        &self,
        worker_id: &str,
        generation: i64,
    ) -> Result<DeliveryStatus, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row(
                "SELECT outcome.result_source,outcome.current_report_id,
                        outcome.current_report_revision,report.kind,report.summary
                 FROM orchestration_worker_delivery_outcomes AS outcome
                 LEFT JOIN orchestration_worker_reports AS report
                   ON report.report_id=outcome.current_report_id
                 WHERE outcome.worker_id=?1 AND outcome.generation=?2",
                params![worker_id, generation],
                |row| {
                    Ok(DeliveryStatus {
                        result_source: result_source(&row.get::<_, String>(0)?),
                        current_report_id: row.get(1)?,
                        current_report_revision: row.get(2)?,
                        current_report_kind: row
                            .get::<_, Option<String>>(3)?
                            .as_deref()
                            .and_then(report_kind),
                        current_report_summary: row.get(4)?,
                    })
                },
            )
            .optional()
            .map_err(db_error)
            .map(|status| status.unwrap_or_default())
    }
}

impl Default for DeliveryStatus {
    fn default() -> Self {
        Self {
            result_source: ResultSource::None,
            current_report_id: None,
            current_report_revision: None,
            current_report_kind: None,
            current_report_summary: None,
        }
    }
}

pub(super) fn record_terminal_outcome(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    reason: Option<&str>,
    now_ms: i64,
) -> Result<(), String> {
    let has_current_report: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_worker_reports
                            WHERE worker_id=?1 AND generation=?2 AND state='current')",
            params![worker_id, generation],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if !has_current_report {
        upsert_outcome(
            transaction,
            worker_id,
            generation,
            OutcomeUpdate {
                source: ResultSource::TerminalReceipt,
                report_id: None,
                revision: None,
                reason,
            },
            now_ms,
        )?;
    }
    Ok(())
}

/// Advance a worker's parent-facing result exactly once per replacement.
///
/// Mail is a delivery notice for the prior result, so it must be acknowledged
/// in the same transaction as the state change. Keeping this in one helper
/// prevents explicit reports and captured final answers from drifting apart.
pub(super) fn supersede_current_report_in_transaction(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    now_ms: i64,
) -> Result<bool, String> {
    let superseded = transaction
        .execute(
            "UPDATE orchestration_worker_reports SET state='superseded'
             WHERE worker_id=?1 AND generation=?2 AND state='current'",
            params![worker_id, generation],
        )
        .map_err(db_error)?
        > 0;
    if superseded {
        transaction
            .execute(
                "UPDATE orchestration_mailbox SET acknowledged_at_ms=COALESCE(acknowledged_at_ms, ?3)
                 WHERE worker_id=?1 AND generation=?2 AND kind='report' AND acknowledged_at_ms IS NULL",
                params![worker_id, generation, now_ms],
            )
            .map_err(db_error)?;
    }
    Ok(superseded)
}

pub(super) fn upsert_outcome(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    update: OutcomeUpdate<'_>,
    now_ms: i64,
) -> Result<(), String> {
    transaction.execute(
        "INSERT INTO orchestration_worker_delivery_outcomes(worker_id,generation,result_source,current_report_id,current_report_revision,reason,updated_at_ms)
         VALUES(?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(worker_id,generation) DO UPDATE SET result_source=excluded.result_source,current_report_id=excluded.current_report_id,current_report_revision=excluded.current_report_revision,reason=excluded.reason,updated_at_ms=excluded.updated_at_ms",
        params![worker_id, generation, result_source_name(update.source), update.report_id, update.revision, update.reason, now_ms],
    ).map_err(db_error)?;
    Ok(())
}

fn result_source(value: &str) -> ResultSource {
    match value {
        "explicit" => ResultSource::Explicit,
        "fallback" => ResultSource::Fallback,
        "terminal_receipt" => ResultSource::TerminalReceipt,
        _ => ResultSource::None,
    }
}
fn report_kind(value: &str) -> Option<ReportKind> {
    ReportKind::parse(value).ok()
}
pub(super) fn result_source_name(value: ResultSource) -> &'static str {
    match value {
        ResultSource::Explicit => "explicit",
        ResultSource::Fallback => "fallback",
        ResultSource::TerminalReceipt => "terminal_receipt",
        ResultSource::None => "none",
    }
}
