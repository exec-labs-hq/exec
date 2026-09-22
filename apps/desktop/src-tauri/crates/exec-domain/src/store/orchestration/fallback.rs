use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};

use super::super::{db_error, Store};
use super::delivery::{
    supersede_current_report_in_transaction, upsert_outcome, OutcomeUpdate, ResultSource,
    FALLBACK_TRUNCATION_MARKER, REPORT_MAX_SCALARS,
};
use super::mailbox::mailbox_insert_in_transaction;

impl Store {
    /// Capture a managed worker's final assistant message as a fallback report
    /// when its conversation has gone idle without an explicit report.
    ///
    /// This is called when a worker conversation completes a turn. It is a
    /// no-op unless the conversation belongs to a live managed worker attempt
    /// that has not already delivered an explicit final report, so it is safe
    /// to call on every turn completion. Returning true means a fallback was
    /// newly written, which also enqueues the parent's wake.
    ///
    /// Without this, a managed worker that finishes and goes idle without
    /// running `report` hands its parent nothing: liveness reads Ready but the
    /// result stays trapped in the worker's own transcript.
    pub fn capture_managed_worker_fallback_for_conversation(
        &self,
        conversation_id: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let attempt: Option<(String, i64)> = transaction
            .query_row(
                "SELECT worker_id, generation FROM orchestration_worker_attempts
                 WHERE child_conversation_id = ?1 AND interface_mode = 'managed'
                   AND state = 'running'",
                params![conversation_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((worker_id, generation)) = attempt else {
            return Ok(false);
        };
        let captured =
            capture_managed_fallback_in_transaction(&transaction, &worker_id, generation, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(captured)
    }

    /// Deliver a coding agent's verbatim failure text to the parent as the
    /// worker's report.
    ///
    /// Called when the harness raises a session error for a worker's
    /// conversation. It is a no-op unless the conversation belongs to a live
    /// managed worker attempt that has not already delivered an explicit final
    /// report. Returning true means the failure was delivered and the parent
    /// was woken, so a dead or exhausted coding agent never leaves the parent
    /// waiting with no account of why.
    pub fn capture_worker_failure_for_conversation(
        &self,
        conversation_id: &str,
        message: &str,
        now_ms: i64,
    ) -> Result<bool, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let attempt: Option<(String, i64)> = transaction
            .query_row(
                "SELECT worker_id, generation FROM orchestration_worker_attempts
                 WHERE child_conversation_id = ?1 AND interface_mode = 'managed'
                   AND state = 'running'",
                params![conversation_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        let Some((worker_id, generation)) = attempt else {
            return Ok(false);
        };
        let captured = capture_worker_failure_in_transaction(
            &transaction,
            &worker_id,
            generation,
            message,
            now_ms,
        )?;
        transaction.commit().map_err(db_error)?;
        Ok(captured)
    }
}

/// Capture the authoritative final assistant message for a settled managed
/// attempt when the worker did not provide a final direct report.
///
/// The caller owns the same transaction that settles the attempt. That keeps
/// the fallback and terminal receipt ordered even when the process exits as
/// soon as the write commits.
pub(super) fn capture_managed_fallback_in_transaction(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    now_ms: i64,
) -> Result<bool, String> {
    if has_current_final_explicit(transaction, worker_id, generation)? {
        return Ok(false);
    }
    let conversation_id: Option<String> = transaction
        .query_row(
            "SELECT child_conversation_id FROM orchestration_worker_attempts
             WHERE worker_id=?1 AND generation=?2 AND interface_mode='managed'",
            params![worker_id, generation],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?
        .flatten();
    let Some(conversation_id) = conversation_id else {
        return Ok(false);
    };
    let message: Option<String> = transaction
        .query_row(
            "SELECT text_content FROM conversation_items
             WHERE conversation_id=?1 AND source='harness' AND kind='assistant_message'
               AND text_content IS NOT NULL AND trim(text_content) <> ''
               AND turn_id=(
                 SELECT id FROM conversation_turns
                 WHERE conversation_id=?1
                 ORDER BY ordinal DESC LIMIT 1
               )
             ORDER BY sequence DESC LIMIT 1",
            [conversation_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    let Some(message) = message else {
        return Ok(false);
    };
    let summary = truncate_fallback(&message);
    write_synthesized_report_in_transaction(
        transaction,
        worker_id,
        generation,
        &summary,
        "fallback",
        now_ms,
    )
}

/// Deliver the coding agent's own failure text to the parent, verbatim.
///
/// When the harness reports an error (crashed, usage limit reached, signed
/// out - whatever the vendor says) that message is the only honest account of
/// what happened. Exec does not classify or rewrite it: it captures the exact
/// words as the worker's report so the parent hears the truth and can decide.
/// Skipped when the worker already delivered an explicit final report, so a
/// late transport-close error never clobbers a genuine result.
pub(super) fn capture_worker_failure_in_transaction(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    message: &str,
    now_ms: i64,
) -> Result<bool, String> {
    if has_current_final_explicit(transaction, worker_id, generation)? {
        return Ok(false);
    }
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let summary = truncate_fallback(trimmed);
    write_synthesized_report_in_transaction(
        transaction,
        worker_id,
        generation,
        &summary,
        "failure",
        now_ms,
    )
}

/// Insert one Exec-authored report (source `fallback`) and wake the parent.
///
/// `dedup_prefix` scopes the content-addressed request id so an idle capture
/// and a failure capture for the same worker never collide, while a repeat of
/// the identical message is still a no-op. Returns false when that exact report
/// was already written.
fn write_synthesized_report_in_transaction(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
    summary: &str,
    dedup_prefix: &str,
    now_ms: i64,
) -> Result<bool, String> {
    let digest = format!("{:x}", Sha256::digest(summary.as_bytes()));
    let request_id = format!("{dedup_prefix}:{digest}");
    let existing: Option<String> = transaction
        .query_row(
            "SELECT report_id FROM orchestration_worker_reports
             WHERE worker_id=?1 AND generation=?2 AND request_id=?3",
            params![worker_id, generation, request_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if existing.is_some() {
        return Ok(false);
    }
    supersede_current_report_in_transaction(transaction, worker_id, generation, now_ms)?;
    let revision: i64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(revision),0)+1 FROM orchestration_worker_reports
         WHERE worker_id=?1 AND generation=?2",
            params![worker_id, generation],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let report_id = format!("report_{}", uuid::Uuid::new_v4());
    transaction.execute(
        "INSERT INTO orchestration_worker_reports(
           report_id,worker_id,generation,revision,state,source,kind,summary,artifacts_json,request_id,input_digest,created_at_ms
         ) VALUES(?1,?2,?3,?4,'current','fallback','final',?5,'[]',?6,?7,?8)",
        params![report_id, worker_id, generation, revision, summary, request_id, digest, now_ms],
    ).map_err(db_error)?;
    mailbox_insert_in_transaction(
        transaction,
        worker_id,
        generation,
        "report",
        summary,
        &report_id,
        now_ms,
    )?;
    upsert_outcome(
        transaction,
        worker_id,
        generation,
        OutcomeUpdate {
            source: ResultSource::Fallback,
            report_id: Some(&report_id),
            revision: Some(revision),
            reason: None,
        },
        now_ms,
    )?;
    Ok(true)
}

fn has_current_final_explicit(
    transaction: &Transaction<'_>,
    worker_id: &str,
    generation: i64,
) -> Result<bool, String> {
    transaction
        .query_row(
            "SELECT 1 FROM orchestration_worker_reports
             WHERE worker_id=?1 AND generation=?2 AND state='current'
               AND source='explicit' AND kind='final'",
            params![worker_id, generation],
            |_| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
        .map_err(db_error)
}

pub(super) fn truncate_fallback(value: &str) -> String {
    if value.chars().count() <= REPORT_MAX_SCALARS {
        return value.to_string();
    }
    let retained = REPORT_MAX_SCALARS.saturating_sub(FALLBACK_TRUNCATION_MARKER.chars().count());
    value.chars().take(retained).collect::<String>() + FALLBACK_TRUNCATION_MARKER
}
