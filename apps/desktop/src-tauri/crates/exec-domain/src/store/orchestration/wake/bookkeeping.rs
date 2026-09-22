//! Durable wake anchors, budget spending, and diagnostic skip records.

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::super::super::{db_error, Store};

impl Store {
    /// Record that a parent was woken, and spend one unit of its budget.
    ///
    /// Recording happens before delivery, so a failed delivery cannot spin
    /// the scheduler by making the same turn immediately eligible again.
    pub fn record_parent_wake(
        &self,
        run_id: &str,
        pending_mail: i64,
        stalled_workers: i64,
        now_ms: i64,
    ) -> Result<(), String> {
        let mut guard = self.lock_connection()?;
        let tx = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let spent: Option<i64> = tx
            .query_row(
                "SELECT wakes_in_window FROM orchestration_parent_wakes WHERE run_id = ?1",
                params![run_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        let taken = spent.unwrap_or(0) + 1;
        tx.execute(
            "INSERT INTO orchestration_parent_wakes(
               run_id,last_wake_at_ms,pending_mail_at_last_wake,window_started_at_ms,
               wakes_in_window,stalled_workers_at_last_wake,paused_at_ms,last_skip_reason,updated_at_ms
             ) VALUES(?1,?2,?3,?2,?4,?5,NULL,NULL,?2)
             ON CONFLICT(run_id) DO UPDATE SET
               last_wake_at_ms=?2,pending_mail_at_last_wake=?3,wakes_in_window=?4,
               stalled_workers_at_last_wake=?5,last_skip_reason=NULL,updated_at_ms=?2",
            params![run_id, now_ms, pending_mail, taken, stalled_workers],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)
    }

    /// Keep a bounded parent delivery eligible for its next page.
    ///
    /// A wake records the full unread count before its turn is sent.  Once a
    /// turn accepts only one bounded page, storing the remaining count would
    /// make the scheduler believe there is no new mail and strand the rest.
    /// Recording one less than the remaining count keeps exactly one future
    /// wake eligible after the cooldown, without allowing a tight wake loop.
    pub fn retain_parent_wake_page(
        &self,
        run_id: &str,
        remaining_mail: i64,
        now_ms: i64,
    ) -> Result<(), String> {
        let observed_mail = remaining_mail.saturating_sub(1).max(0);
        self.lock_connection()?
            .execute(
                "UPDATE orchestration_parent_wakes
                 SET pending_mail_at_last_wake=?2,updated_at_ms=?3
                 WHERE run_id=?1",
                params![run_id, observed_mail, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Mark a run as paused until a person continues it, retaining the first pause time.
    pub fn pause_parent_wakes(&self, run_id: &str, now_ms: i64) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_parent_wakes
                 SET paused_at_ms=?2,last_skip_reason='awaiting_human',updated_at_ms=?2
                 WHERE run_id=?1 AND paused_at_ms IS NULL",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    /// A person approved another batch of autonomous progress.
    pub fn resume_parent_wakes(&self, run_id: &str, now_ms: i64) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_parent_wakes
                 SET paused_at_ms=NULL,wakes_in_window=0,last_skip_reason=NULL,updated_at_ms=?2
                 WHERE run_id=?1",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    /// Start a Run's wake clock without spending budget.
    pub fn anchor_parent_wake(&self, run_id: &str, now_ms: i64) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO orchestration_parent_wakes(
                   run_id,last_wake_at_ms,pending_mail_at_last_wake,window_started_at_ms,
                   wakes_in_window,last_skip_reason,updated_at_ms
                 ) VALUES(?1,?2,0,?2,0,'anchored',?2)
                 ON CONFLICT(run_id) DO NOTHING",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Note why an already-anchored Run was not given another parent turn.
    pub fn record_parent_wake_skip(
        &self,
        run_id: &str,
        reason: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE orchestration_parent_wakes
                 SET last_skip_reason=?2,updated_at_ms=?3 WHERE run_id=?1",
                params![run_id, reason, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
}
