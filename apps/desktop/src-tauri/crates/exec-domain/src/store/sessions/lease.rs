use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::{db_error, Store};
use super::accept::{read, COLUMNS};
use super::{StartPatch, StartRequest, StartState, START_LEASE_MS};

impl Store {
    /// Claim the oldest open start whose lease is free, for a worker.
    ///
    /// The claim bumps `lease_epoch`; every later transition names that epoch,
    /// so a worker that lost its lease can never move the row again.
    pub fn claim_next_start(&self, now_ms: i64) -> Result<Option<(StartRequest, i64)>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let key: Option<String> = transaction
            .query_row(
                "SELECT idempotency_key FROM agent_start_requests
                 WHERE state NOT IN ('prompted','failed') AND stop_requested_at_ms IS NULL
                   AND (lease_expires_at_ms IS NULL OR lease_expires_at_ms < ?1)
                 ORDER BY created_at_ms,idempotency_key LIMIT 1",
                [now_ms],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let Some(key) = key else {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        };
        transaction
            .execute(
                "UPDATE agent_start_requests SET lease_epoch=lease_epoch+1,lease_expires_at_ms=?2,updated_at_ms=?3
                 WHERE idempotency_key=?1",
                params![key, now_ms + START_LEASE_MS, now_ms],
            )
            .map_err(db_error)?;
        let request: StartRequest = transaction
            .query_row(
                &format!("SELECT {COLUMNS} FROM agent_start_requests WHERE idempotency_key=?1"),
                [&key],
                read,
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)?;
        let epoch = request.lease_epoch;
        Ok(Some((request, epoch)))
    }

    /// Move a start to its next state, only for the current epoch and only while
    /// no stop was recorded. False means the lease was lost or the start was
    /// cancelled, and the worker must begin no further effect.
    pub fn advance_start(
        &self,
        key: &str,
        epoch: i64,
        to: StartState,
        patch: &StartPatch<'_>,
        now_ms: i64,
    ) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE agent_start_requests
                 SET state=?3,lease_expires_at_ms=?4,updated_at_ms=?4,
                     worktree_path=COALESCE(?5,worktree_path),
                     branch_name=COALESCE(?6,branch_name),
                     base_sha=COALESCE(?7,base_sha)
                 WHERE idempotency_key=?1 AND lease_epoch=?2 AND stop_requested_at_ms IS NULL
                   AND state NOT IN ('prompted','failed')",
                params![
                    key,
                    epoch,
                    to.as_str(),
                    now_ms + START_LEASE_MS,
                    patch.worktree_path,
                    patch.branch_name,
                    patch.base_sha,
                ],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// Keep a lease while a long step runs.
    pub fn renew_start_lease(&self, key: &str, epoch: i64, now_ms: i64) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE agent_start_requests SET lease_expires_at_ms=?3
                 WHERE idempotency_key=?1 AND lease_epoch=?2 AND stop_requested_at_ms IS NULL
                   AND state NOT IN ('prompted','failed')",
                params![key, epoch, now_ms + START_LEASE_MS],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// End a start as failed, for the current epoch.
    pub fn fail_start(
        &self,
        key: &str,
        epoch: i64,
        reason: &str,
        detail: Option<&str>,
        now_ms: i64,
    ) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE agent_start_requests
                 SET state='failed',reason_code=?3,reason_detail=?5,lease_expires_at_ms=NULL,updated_at_ms=?4
                 WHERE idempotency_key=?1 AND lease_epoch=?2 AND state NOT IN ('prompted','failed')",
                params![key, epoch, reason, now_ms, detail],
            )
            .map_err(db_error)?;
        Ok(changed == 1)
    }

    /// Open starts past their deadline that no worker is finishing.
    pub fn overdue_starts(&self, now_ms: i64, limit: i64) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT idempotency_key FROM agent_start_requests
                 WHERE state NOT IN ('prompted','failed') AND stop_requested_at_ms IS NULL
                   AND deadline_at_ms < ?1 ORDER BY deadline_at_ms LIMIT ?2",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![now_ms, limit], |row| row.get(0))
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<String>>>()
            .map_err(db_error)
    }
}
