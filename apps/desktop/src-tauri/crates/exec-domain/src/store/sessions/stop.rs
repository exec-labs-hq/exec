use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::{db_error, Store};
use super::accept::{read, COLUMNS};
use super::{StartRequest, StartState, StopOutcome, StopTarget};

impl Store {
    /// Record a stop in one transaction, so an in-flight starter's next commit
    /// fails and nothing new begins once this returns.
    ///
    /// A start that never created anything is closed at once. Otherwise a stop
    /// worker finishes it. Stopping twice is stopping once.
    pub fn request_stop(
        &self,
        user_id: &str,
        target: StopTarget<'_>,
        now_ms: i64,
    ) -> Result<Option<StopOutcome>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let (column, value) = match target {
            StopTarget::Request(key) => ("idempotency_key", key),
            StopTarget::Conversation(id) => ("conversation_id", id),
        };
        let found: Option<StartRequest> = transaction
            .query_row(
                &format!(
                    "SELECT {COLUMNS} FROM agent_start_requests WHERE {column}=?1 AND user_id=?2"
                ),
                params![value, user_id],
                read,
            )
            .optional()
            .map_err(db_error)?;
        let Some(request) = found else {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        };
        let nothing_created =
            request.state == StartState::Accepted && request.stop_requested_at_ms.is_none();
        transaction
            .execute(
                "UPDATE agent_start_requests
                 SET stop_requested_at_ms=COALESCE(stop_requested_at_ms,?2),
                     lease_epoch=CASE WHEN stop_requested_at_ms IS NULL THEN lease_epoch+1 ELSE lease_epoch END,
                     state=CASE WHEN state IN ('prompted','failed') THEN state ELSE 'failed' END,
                     reason_code=CASE WHEN state IN ('prompted','failed') THEN reason_code ELSE 'cancelled' END,
                     closed_at_ms=CASE WHEN ?3 THEN COALESCE(closed_at_ms,?2) ELSE closed_at_ms END,
                     updated_at_ms=?2
                 WHERE idempotency_key=?1",
                params![request.idempotency_key, now_ms, nothing_created],
            )
            .map_err(db_error)?;
        let after: StartRequest = transaction
            .query_row(
                &format!("SELECT {COLUMNS} FROM agent_start_requests WHERE idempotency_key=?1"),
                [&request.idempotency_key],
                read,
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(StopOutcome {
            key: after.idempotency_key,
            closed: after.closed_at_ms.is_some(),
            request_state: after.state,
        }))
    }

    /// Stopped starts whose session may still exist and is not closed yet.
    pub fn starts_needing_close(&self, limit: i64) -> Result<Vec<StartRequest>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {COLUMNS} FROM agent_start_requests
                 WHERE stop_requested_at_ms IS NOT NULL AND closed_at_ms IS NULL
                 ORDER BY stop_requested_at_ms LIMIT ?1"
            ))
            .map_err(db_error)?;
        let rows = statement.query_map([limit], read).map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// Mark a stop finished: the session is closed and its capability revoked.
    pub fn mark_start_closed(&self, key: &str, now_ms: i64) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE agent_start_requests SET closed_at_ms=COALESCE(closed_at_ms,?2),updated_at_ms=?2
                 WHERE idempotency_key=?1",
                params![key, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
