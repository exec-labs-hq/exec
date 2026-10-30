//! Durable wake anchors, budget spending, and diagnostic skip records.

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use crate::store::{db_error, Store};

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

    /// Gather the durable facts the wake scheduler needs for one parent.
    pub fn orchestration_parent_wake_inputs(
        &self,
        run_id: &str,
        parent_worker_id: &str,
        parent_available: crate::orchestration::wake::ParentAvailability,
        parent_gone: bool,
        now_ms: i64,
    ) -> Result<crate::orchestration::wake::WakeInputs, String> {
        use super::inbox::CURSOR;
        use crate::orchestration::wake::{WakeInputs, WORKER_STALL_AFTER_MS};

        let guard = self.lock_connection()?;
        let (pending_mail, oldest_unread_mail_at_ms): (i64, Option<i64>) = guard
            .query_row(
                &format!(
                    "SELECT COUNT(*), MIN(created_at_ms)
                     FROM orchestration_messages
                     WHERE to_worker_id = ?1 AND run_seq > {CURSOR}
                       AND (kind IN ('result', 'question') OR (kind = 'status' AND event = 'settled'))"
                ),
                params![parent_worker_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(db_error)?;

        let stalled_workers: i64 = guard
            .query_row(
                "SELECT COUNT(*)
                 FROM orchestration_workers AS worker
                 JOIN orchestration_worker_attempts AS attempt
                   ON attempt.worker_id = worker.id
                  AND attempt.generation = worker.current_generation
                 WHERE worker.parent_worker_id = ?1
                   AND attempt.state = 'running'
                   AND COALESCE(attempt.activity_at_ms, attempt.started_at_ms) <= ?2",
                params![parent_worker_id, now_ms - WORKER_STALL_AFTER_MS],
                |row| row.get(0),
            )
            .map_err(db_error)?;

        let child_or_queued: bool = guard
            .query_row(
                "SELECT EXISTS(
                   SELECT 1 FROM orchestration_workers
                   WHERE parent_worker_id = ?1 AND state IN ('starting', 'active')
                 ) OR EXISTS(
                   SELECT 1 FROM orchestration_queued_requests
                   WHERE parent_worker_id = ?1
                 )",
                params![parent_worker_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;

        let (
            last_wake_at_ms,
            pending_mail_at_last_wake,
            stalled_workers_at_last_wake,
            autonomous_wakes,
        ): (i64, i64, i64, i64) = guard
            .query_row(
                "SELECT last_wake_at_ms, pending_mail_at_last_wake,
                        stalled_workers_at_last_wake, wakes_in_window
                 FROM orchestration_parent_wakes
                 WHERE run_id = ?1",
                params![run_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(db_error)?
            .unwrap_or((0, 0, 0, 0));

        Ok(WakeInputs {
            parent: parent_available,
            parent_gone,
            pending_mail,
            pending_mail_at_last_wake,
            oldest_unread_mail_at_ms,
            stalled_workers,
            stalled_workers_at_last_wake,
            has_outstanding_work: pending_mail > 0 || child_or_queued,
            last_wake_at_ms,
            autonomous_wakes,
            now_ms,
        })
    }
}

#[cfg(test)]
mod tests {
    use rusqlite::params;

    use crate::orchestration::message::{MessageKind, SystemEvent};
    use crate::orchestration::wake::{ParentAvailability, WORKER_STALL_AFTER_MS};
    use crate::store::orchestration::inbox::acknowledge_through;
    use crate::store::orchestration::message_fixture::{swarm, NOW};

    #[test]
    fn parent_wake_inputs_reads_milestone_messages_stalls_and_wake_anchors() {
        let s = swarm();
        // Ordinary progress status is not a wake milestone.
        s.insert(&s.message(&s.a, &s.root, MessageKind::Status, "working", "k-status"));
        let mut q = s.message(&s.a, &s.root, MessageKind::Question, "need input", "k-q");
        q.now_ms = NOW - 30_000;
        let q_row = s.insert(&q);
        let mut r = s.message(&s.b, &s.root, MessageKind::Result, "done", "k-r");
        r.now_ms = NOW - 10_000;
        s.insert(&r);
        s.system_status(SystemEvent::Settled, "k-settled");

        s.store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO orchestration_worker_attempts(
                   worker_id,generation,candidate_position,interface_mode,harness_id,
                   state,may_have_mutated,started_at_ms
                 ) VALUES(?1,1,0,'managed','codex','running',0,?2)",
                params![s.a.id, NOW - WORKER_STALL_AFTER_MS - 1_000],
            )
            .unwrap();
        s.store
            .record_parent_wake(&s.run_id, 1, 0, NOW - 60_000)
            .unwrap();

        let inputs = s
            .store
            .orchestration_parent_wake_inputs(
                &s.run_id,
                &s.root.id,
                ParentAvailability::Ready,
                false,
                NOW,
            )
            .unwrap();
        assert_eq!(inputs.pending_mail, 3);
        assert_eq!(inputs.oldest_unread_mail_at_ms, Some(NOW - 30_000));
        assert_eq!(inputs.stalled_workers, 1);
        assert!(inputs.has_outstanding_work);
        assert_eq!(inputs.last_wake_at_ms, NOW - 60_000);
        assert_eq!(inputs.pending_mail_at_last_wake, 1);
        assert_eq!(inputs.autonomous_wakes, 1);

        acknowledge_through(
            &s.store.lock_connection().unwrap(),
            &s.root.id,
            q_row.run_seq,
            NOW,
        )
        .unwrap();
        let after_ack = s
            .store
            .orchestration_parent_wake_inputs(
                &s.run_id,
                &s.root.id,
                ParentAvailability::Ready,
                false,
                NOW,
            )
            .unwrap();
        assert_eq!(after_ack.pending_mail, 2);
        assert_eq!(after_ack.oldest_unread_mail_at_ms, Some(NOW - 10_000));
    }
}
