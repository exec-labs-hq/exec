use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::super::{db_error, Store};

const MAX_REPLY_BYTES: usize = 65_536;

/// The durable result of a file request.  Returning this on a replay is what
/// makes a duplicate outbox file harmless to the command dispatcher.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessedRequestWrite {
    pub reply_json: String,
    pub created_at_ms: i64,
    /// True only for the caller that durably reserved this request key.
    pub inserted: bool,
}

impl Store {
    /// Read the reply already committed for one request identity.
    pub fn processed_file_request(
        &self,
        run_id: &str,
        worker_id: &str,
        request_id: &str,
    ) -> Result<Option<ProcessedRequestWrite>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT reply_json,created_at_ms FROM orchestration_processed_requests
                 WHERE run_id=?1 AND worker_id=?2 AND request_id=?3",
                params![run_id, worker_id, request_id],
                |row| {
                    Ok(ProcessedRequestWrite {
                        reply_json: row.get(0)?,
                        created_at_ms: row.get(1)?,
                        inserted: false,
                    })
                },
            )
            .optional()
            .map_err(db_error)
    }

    /// Persist one reply, or return the reply that won a concurrent race.
    ///
    /// The daemon reads this before dispatching and writes it after obtaining
    /// the reply.  A single file-channel sweeper is the effect coordinator;
    /// this unique key provides the durable replay boundary across restarts.
    pub fn record_processed_file_request(
        &self,
        run_id: &str,
        worker_id: &str,
        request_id: &str,
        reply_json: &str,
        now_ms: i64,
    ) -> Result<ProcessedRequestWrite, String> {
        if run_id.is_empty()
            || worker_id.is_empty()
            || request_id.is_empty()
            || request_id.len() > 256
            || reply_json.is_empty()
            || reply_json.len() > MAX_REPLY_BYTES
            || serde_json::from_str::<serde_json::Value>(reply_json).is_err()
        {
            return Err("The file request receipt is invalid.".to_string());
        }
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let inserted = transaction
            .execute(
                "INSERT INTO orchestration_processed_requests(
                   run_id,worker_id,request_id,reply_json,created_at_ms
                 ) VALUES(?1,?2,?3,?4,?5)
                 ON CONFLICT(run_id,worker_id,request_id) DO NOTHING",
                params![run_id, worker_id, request_id, reply_json, now_ms],
            )
            .map_err(db_error)?;
        let receipt = transaction
            .query_row(
                "SELECT reply_json,created_at_ms FROM orchestration_processed_requests
                 WHERE run_id=?1 AND worker_id=?2 AND request_id=?3",
                params![run_id, worker_id, request_id],
                |row| {
                    Ok(ProcessedRequestWrite {
                        reply_json: row.get(0)?,
                        created_at_ms: row.get(1)?,
                        inserted: inserted == 1,
                    })
                },
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(receipt)
    }

    /// Replace a durable pre-dispatch reply with the operation's final reply.
    ///
    /// File dispatch reserves its replay key before invoking a handler. If the
    /// process crashes between the handler's durable effect and this update,
    /// the reserved reply remains and a retry cannot apply the effect again.
    /// The compare-and-set preserves the first canonical reply if another
    /// recovery path has already completed the request.
    pub fn complete_processed_file_request(
        &self,
        run_id: &str,
        worker_id: &str,
        request_id: &str,
        pending_reply_json: &str,
        final_reply_json: &str,
    ) -> Result<ProcessedRequestWrite, String> {
        if run_id.is_empty()
            || worker_id.is_empty()
            || request_id.is_empty()
            || request_id.len() > 256
            || pending_reply_json.is_empty()
            || final_reply_json.is_empty()
            || final_reply_json.len() > MAX_REPLY_BYTES
            || serde_json::from_str::<serde_json::Value>(pending_reply_json).is_err()
            || serde_json::from_str::<serde_json::Value>(final_reply_json).is_err()
        {
            return Err("The file request receipt is invalid.".to_string());
        }
        let mut guard = self.lock_connection()?;
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE orchestration_processed_requests
                 SET reply_json=?4
                 WHERE run_id=?1 AND worker_id=?2 AND request_id=?3
                   AND reply_json=?5",
                params![
                    run_id,
                    worker_id,
                    request_id,
                    final_reply_json,
                    pending_reply_json
                ],
            )
            .map_err(db_error)?;
        let receipt = transaction
            .query_row(
                "SELECT reply_json,created_at_ms FROM orchestration_processed_requests
                 WHERE run_id=?1 AND worker_id=?2 AND request_id=?3",
                params![run_id, worker_id, request_id],
                |row| {
                    Ok(ProcessedRequestWrite {
                        reply_json: row.get(0)?,
                        created_at_ms: row.get(1)?,
                        inserted: false,
                    })
                },
            )
            .optional()
            .map_err(db_error)?
            .ok_or_else(|| "The file request receipt is unavailable.".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok(receipt)
    }
}
