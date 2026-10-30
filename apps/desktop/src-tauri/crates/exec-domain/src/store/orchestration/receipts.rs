//! Parent-owned delegation request receipts.
//!
//! Worker mail belongs to a real worker generation. These records instead
//! answer what happened to a parent request, including requests refused before
//! a worker exists. They are deliberately small and never duplicate task text
//! or a worker transcript.

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::admission_support::ensure_active_run;
use super::types::{
    DelegationReceiptCreate, DelegationReceiptRequest, DelegationReceiptState,
    DelegationReceiptView,
};

const RECEIPT_COLUMNS: &str =
    "id,role_id,state,worker_id,queue_id,failure_code,failure_message,created_at_ms,updated_at_ms";

fn state_from_db(value: &str) -> rusqlite::Result<DelegationReceiptState> {
    match value {
        "pending" => Ok(DelegationReceiptState::Pending),
        "queued" => Ok(DelegationReceiptState::Queued),
        "started" => Ok(DelegationReceiptState::Started),
        "refused" => Ok(DelegationReceiptState::Refused),
        "settled" => Ok(DelegationReceiptState::Settled),
        _ => Err(rusqlite::Error::InvalidColumnType(
            2,
            "state".to_owned(),
            rusqlite::types::Type::Text,
        )),
    }
}

fn receipt_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DelegationReceiptView> {
    let state: String = row.get(2)?;
    Ok(DelegationReceiptView {
        id: row.get(0)?,
        role_id: row.get(1)?,
        state: state_from_db(&state)?,
        worker_id: row.get(3)?,
        queue_id: row.get(4)?,
        failure_code: row.get(5)?,
        failure_message: row.get(6)?,
        created_at_ms: row.get(7)?,
        updated_at_ms: row.get(8)?,
    })
}

fn receipt_query(where_clause: &str) -> String {
    format!("SELECT {RECEIPT_COLUMNS} FROM orchestration_delegation_receipts WHERE {where_clause}")
}

impl Store {
    /// Record one request before eligibility or admission is evaluated.
    ///
    /// A supplied idempotency key returns the original receipt. This preserves
    /// a truthful outcome across retries without creating another request.
    pub fn create_delegation_receipt(
        &self,
        request: &DelegationReceiptRequest<'_>,
    ) -> Result<DelegationReceiptCreate, String> {
        let key = request
            .idempotency_key
            .map(str::trim)
            .filter(|key| !key.is_empty());
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if let Some(key) = key {
            if let Some(receipt) = transaction
                .query_row(
                    &receipt_query("user_id = ?1 AND idempotency_key = ?2"),
                    params![request.user_id, key],
                    receipt_from_row,
                )
                .optional()
                .map_err(db_error)?
            {
                transaction.commit().map_err(db_error)?;
                return Ok(DelegationReceiptCreate {
                    receipt,
                    created: false,
                });
            }
        }
        let run = ensure_active_run(
            &transaction,
            request.user_id,
            request.thread_id,
            request.parent_conversation_id,
            request.task,
            request.now_ms,
        )?;
        let receipt = DelegationReceiptView {
            id: format!("delegation_{}", uuid::Uuid::new_v4()),
            role_id: request.role_id.to_owned(),
            state: DelegationReceiptState::Pending,
            worker_id: None,
            queue_id: None,
            failure_code: None,
            failure_message: None,
            created_at_ms: request.now_ms,
            updated_at_ms: request.now_ms,
        };
        transaction
            .execute(
                "INSERT INTO orchestration_delegation_receipts(
                   id,run_id,user_id,role_id,idempotency_key,state,worker_id,queue_id,
                   failure_code,failure_message,created_at_ms,updated_at_ms
                 ) VALUES(?1,?2,?3,?4,?5,'pending',NULL,NULL,NULL,NULL,?6,?6)",
                params![
                    receipt.id,
                    run.id,
                    request.user_id,
                    receipt.role_id,
                    key,
                    request.now_ms,
                ],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(DelegationReceiptCreate {
            receipt,
            created: true,
        })
    }

    /// Finish a request that never became a worker.
    pub fn refuse_delegation_receipt(
        &self,
        receipt_id: &str,
        failure_code: &str,
        failure_message: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_delegation_receipts
                 SET state='refused', failure_code=?2, failure_message=?3, updated_at_ms=?4
                 WHERE id=?1 AND state='pending'",
                params![receipt_id, failure_code, failure_message, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    pub fn delegation_receipt_for_queue(&self, queue_id: &str) -> Result<Option<String>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT id FROM orchestration_delegation_receipts WHERE queue_id=?1 AND state='queued'",
                [queue_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
    }

    pub fn settle_delegation_receipt_for_queue(
        &self,
        queue_id: &str,
        failure_code: &str,
        failure_message: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        settle_receipt_for_queue(
            &transaction,
            queue_id,
            None,
            failure_code,
            failure_message,
            now_ms,
        )?;
        transaction.commit().map_err(db_error)
    }
}

pub(super) fn mark_receipt_started(
    transaction: &Transaction<'_>,
    receipt_id: &str,
    user_id: &str,
    run_id: &str,
    worker_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    let changed = transaction
        .execute(
            "UPDATE orchestration_delegation_receipts
             SET state='started', worker_id=?4, queue_id=NULL, updated_at_ms=?5
             WHERE id=?1 AND user_id=?2 AND run_id=?3 AND state IN ('pending','queued')",
            params![receipt_id, user_id, run_id, worker_id, now_ms],
        )
        .map_err(db_error)?;
    if changed == 1 {
        Ok(())
    } else {
        Err("That delegation request is no longer pending.".to_string())
    }
}

pub(super) fn mark_receipt_queued(
    transaction: &Transaction<'_>,
    receipt_id: &str,
    queue_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    let changed = transaction
        .execute(
            "UPDATE orchestration_delegation_receipts
             SET state='queued', queue_id=?2, updated_at_ms=?3
             WHERE id=?1 AND state='pending'",
            params![receipt_id, queue_id, now_ms],
        )
        .map_err(db_error)?;
    if changed == 1 {
        Ok(())
    } else {
        Err("That delegation request is no longer pending.".to_string())
    }
}

/// The one-line outcome a delegation receipt carries for a settled worker.
pub(super) fn terminal_receipt_text(state: &str, failure_code: Option<&str>) -> String {
    match (state, failure_code) {
        ("succeeded", _) => "Worker finished.".to_string(),
        (_, Some("user_stopped")) => "Stopped by you.".to_string(),
        (_, Some("expired")) => "This task did not start before its deadline.".to_string(),
        (_, Some("agent_disabled")) => "This coding agent is disabled in Settings.".to_string(),
        (_, Some("invalid_role")) => "That worker role is no longer available.".to_string(),
        (_, Some("parent_question_timeout")) => {
            "The parent did not answer the worker's question in time.".to_string()
        }
        ("stopped", _) => "Worker stopped.".to_string(),
        _ => "Worker failed.".to_string(),
    }
}

pub(super) fn settle_receipt_for_worker(
    transaction: &Connection,
    worker_id: &str,
    failure_code: Option<&str>,
    now_ms: i64,
) -> Result<(), String> {
    transaction
        .execute(
            "UPDATE orchestration_delegation_receipts
             SET state='settled', failure_code=?2, updated_at_ms=?3
             WHERE worker_id=?1 AND state='started'",
            params![worker_id, failure_code, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}

pub(super) fn settle_receipt_for_queue(
    transaction: &Transaction<'_>,
    queue_id: &str,
    worker_id: Option<&str>,
    failure_code: &str,
    failure_message: &str,
    now_ms: i64,
) -> Result<(), String> {
    transaction
        .execute(
            "UPDATE orchestration_delegation_receipts
             SET state='settled', worker_id=COALESCE(?2, worker_id), failure_code=?3,
                 failure_message=?4, updated_at_ms=?5
             WHERE queue_id=?1 AND state='queued'",
            params![queue_id, worker_id, failure_code, failure_message, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}

pub(super) fn read_receipts_for_run(
    connection: &rusqlite::Connection,
    run_id: &str,
) -> Result<Vec<DelegationReceiptView>, String> {
    let mut statement = connection
        .prepare(&format!(
            "SELECT {RECEIPT_COLUMNS} FROM orchestration_delegation_receipts
             WHERE run_id=?1 ORDER BY created_at_ms, id"
        ))
        .map_err(db_error)?;
    let rows = statement
        .query_map([run_id], receipt_from_row)
        .map_err(db_error)?;
    rows.map(|row| row.map_err(db_error)).collect()
}
