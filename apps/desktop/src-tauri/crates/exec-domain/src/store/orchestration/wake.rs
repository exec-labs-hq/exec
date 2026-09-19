//! Durable wake bookkeeping and the snapshot the scheduler decides from.
//!
//! The policy in [`crate::orchestration::wake`] is pure. This is the half
//! that remembers: when each parent was last woken, how much mail it had been
//! told about, and how much of its budget is spent. All of it survives a
//! restart, because a daemon that forgets its budget on every crash turns a
//! crash loop into a wake loop.

use rusqlite::{OptionalExtension, TransactionBehavior, params};

use super::super::{Store, db_error};
use crate::orchestration::wake::{ParentAvailability, WakeCounts, WakeInputs};

/// One run the scheduler should evaluate, with every input already gathered.
///
/// Assembled in a single query per run rather than by asking several
/// questions in sequence: the counts must describe one consistent instant,
/// or the scheduler can decide from a state that never existed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WakeCandidate {
    pub run_id: String,
    pub user_id: String,
    pub thread_id: String,
    pub parent_conversation_id: String,
    pub counts: WakeCounts,
    pub inputs: WakeInputs,
    /// Whether this run already has a durable wake anchor.
    ///
    /// Until it does, elapsed time is unmeasurable: every pass would read
    /// "last woken now" and cool down forever. The scheduler anchors an
    /// unanchored run and lets the next pass judge it against a real clock.
    pub anchored: bool,
    /// When autonomous progress was paused awaiting a person, if it is.
    pub paused_at_ms: Option<i64>,
}

/// Map a conversation's stored state onto what the scheduler cares about.
///
/// Only `idle` and `ready` can take a turn. `working` is mid-turn and will
/// poll for itself. `waiting` is blocked on a person, and waking it would
/// talk over a question somebody still owes an answer to.
fn availability(state: Option<&str>) -> ParentAvailability {
    match state {
        Some("idle") | Some("ready") => ParentAvailability::Ready,
        Some("working") => ParentAvailability::Busy,
        _ => ParentAvailability::Unavailable,
    }
}

const CANDIDATE_QUERY: &str = "
SELECT run.id, run.user_id, run.thread_id, run.parent_conversation_id,
       parent.state,
       (SELECT COUNT(*)
          FROM orchestration_mailbox AS box
          JOIN orchestration_workers AS w ON w.id = box.worker_id
         WHERE w.run_id = run.id
           AND box.generation = w.current_generation
           AND box.acknowledged_at_ms IS NULL),
       (SELECT MIN(box.created_at_ms)
          FROM orchestration_mailbox AS box
          JOIN orchestration_workers AS w ON w.id = box.worker_id
         WHERE w.run_id = run.id
           AND box.generation = w.current_generation
           AND box.acknowledged_at_ms IS NULL),
       (SELECT COUNT(*)
          FROM orchestration_workers AS w
          JOIN orchestration_worker_attempts AS a
            ON a.worker_id = w.id AND a.generation = w.current_generation
         WHERE w.run_id = run.id AND a.state IN ('admitting', 'running')),
       (SELECT COUNT(*)
          FROM orchestration_workers AS w
          JOIN orchestration_worker_attempts AS a
            ON a.worker_id = w.id AND a.generation = w.current_generation
         WHERE w.run_id = run.id AND a.state NOT IN ('admitting', 'running')),
       (SELECT COUNT(*) FROM orchestration_queued_requests AS q
         WHERE q.user_id = run.user_id AND q.thread_id = run.thread_id),
       (SELECT COUNT(*)
          FROM orchestration_workers AS w
          JOIN orchestration_worker_attempts AS a
            ON a.worker_id = w.id AND a.generation = w.current_generation
          LEFT JOIN conversations AS c
            ON c.id = a.child_conversation_id AND c.deleted_at IS NULL
         WHERE w.run_id = run.id AND c.state = 'waiting'),
       -- A running worker whose most recent evidence of life is older than
       -- the stall threshold. Conversation time is stored in seconds, so it
       -- is scaled here rather than anywhere downstream.
       (SELECT COUNT(*)
          FROM orchestration_workers AS w
          JOIN orchestration_worker_attempts AS a
            ON a.worker_id = w.id AND a.generation = w.current_generation
          LEFT JOIN conversations AS c
            ON c.id = a.child_conversation_id AND c.deleted_at IS NULL
         WHERE w.run_id = run.id
           AND a.state IN ('admitting', 'running')
           AND MAX(
                 COALESCE(c.updated_at * 1000, 0),
                 COALESCE(a.activity_at_ms, 0),
                 w.updated_at_ms
               ) < ?2),
       wake.last_wake_at_ms, wake.pending_mail_at_last_wake,
       wake.wakes_in_window, wake.stalled_workers_at_last_wake,
       wake.paused_at_ms
FROM orchestration_runs AS run
JOIN conversations AS parent
  ON parent.id = run.parent_conversation_id AND parent.deleted_at IS NULL
LEFT JOIN orchestration_parent_wakes AS wake ON wake.run_id = run.id
WHERE run.state = 'active'
ORDER BY run.created_at_ms
LIMIT ?3";

impl Store {
    /// Active runs and everything needed to decide whether to wake each one.
    ///
    /// A run with no wake row yet reports `anchored: false` and a synthetic
    /// `last_wake_at_ms` of now. The synthetic value keeps a brand-new run
    /// from looking decades overdue; the flag tells the caller the value is
    /// not yet real and must be anchored before it means anything.
    pub fn wake_candidates(&self, limit: i64, now_ms: i64) -> Result<Vec<WakeCandidate>, String> {
        use crate::orchestration::wake::WORKER_STALL_AFTER_MS;
        let stale_before = now_ms.saturating_sub(WORKER_STALL_AFTER_MS);
        let guard = self.lock_connection()?;
        let mut statement = guard.prepare(CANDIDATE_QUERY).map_err(db_error)?;
        let rows = statement
            .query_map(params![stale_before, stale_before, limit.max(1)], |row| {
                let parent_state: Option<String> = row.get(4)?;
                let pending_mail: i64 = row.get(5)?;
                let oldest_unread_mail_at_ms: Option<i64> = row.get(6)?;
                let working: i64 = row.get(7)?;
                let settled: i64 = row.get(8)?;
                let queued: i64 = row.get(9)?;
                let needs_parent: i64 = row.get(10)?;
                let stalled: i64 = row.get(11)?;
                let last_wake_at_ms: Option<i64> = row.get(12)?;
                let pending_mail_at_last_wake: Option<i64> = row.get(13)?;
                let autonomous_wakes: Option<i64> = row.get(14)?;
                let stalled_workers_at_last_wake: Option<i64> = row.get(15)?;
                let paused_at_ms: Option<i64> = row.get(16)?;
                Ok(WakeCandidate {
                    run_id: row.get(0)?,
                    user_id: row.get(1)?,
                    thread_id: row.get(2)?,
                    parent_conversation_id: row.get(3)?,
                    counts: WakeCounts {
                        settled,
                        needs_parent,
                        working,
                        queued,
                        pending_mail,
                        stalled,
                    },
                    inputs: WakeInputs {
                        parent: availability(parent_state.as_deref()),
                        pending_mail,
                        pending_mail_at_last_wake: pending_mail_at_last_wake.unwrap_or(0),
                        oldest_unread_mail_at_ms,
                        stalled_workers: stalled,
                        stalled_workers_at_last_wake: stalled_workers_at_last_wake.unwrap_or(0),
                        // Live workers, waiting requests, or unread mail.
                        // Anything that could still produce a result.
                        has_outstanding_work: working > 0 || queued > 0 || pending_mail > 0,
                        last_wake_at_ms: last_wake_at_ms.unwrap_or(now_ms),
                        autonomous_wakes: autonomous_wakes.unwrap_or(0),
                        now_ms,
                    },
                    anchored: last_wake_at_ms.is_some(),
                    paused_at_ms,
                })
            })
            .map_err(db_error)?;
        rows.map(|row| row.map_err(db_error)).collect()
    }

    /// Record that a parent was woken, and spend one unit of its budget.
    ///
    /// Written *before* the turn is started, not after. A wake that is
    /// recorded and then fails to send costs one skipped cycle; a turn that
    /// is started and then fails to record can be started again immediately,
    /// which is the loop the budget exists to prevent. Given the choice, lose
    /// a wake rather than repeat one.
    ///
    /// The count is cumulative and is never reduced here. Only
    /// [`Store::resume_parent_wakes`] clears it, because the ceiling exists
    /// so that a person sees what unattended progress produced.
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
               run_id, last_wake_at_ms, pending_mail_at_last_wake,
               window_started_at_ms, wakes_in_window, stalled_workers_at_last_wake,
               paused_at_ms, last_skip_reason, updated_at_ms)
             VALUES(?1, ?2, ?3, ?2, ?4, ?5, NULL, NULL, ?2)
             ON CONFLICT(run_id) DO UPDATE SET
               last_wake_at_ms = ?2,
               pending_mail_at_last_wake = ?3,
               wakes_in_window = ?4,
               stalled_workers_at_last_wake = ?5,
               last_skip_reason = NULL,
               updated_at_ms = ?2",
            params![run_id, now_ms, pending_mail, taken, stalled_workers],
        )
        .map_err(db_error)?;
        tx.commit().map_err(db_error)?;
        Ok(())
    }

    /// Mark a run as paused until a person continues it.
    ///
    /// Idempotent: once paused the original moment is kept, so the UI can say
    /// how long the run has been waiting rather than resetting every pass.
    pub fn pause_parent_wakes(&self, run_id: &str, now_ms: i64) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_parent_wakes
                 SET paused_at_ms = ?2, last_skip_reason = 'awaiting_human', updated_at_ms = ?2
                 WHERE run_id = ?1 AND paused_at_ms IS NULL",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    /// A person approved another batch of autonomous progress.
    ///
    /// Clears the pause and the spent budget together. The cooldown anchor is
    /// deliberately left alone: continuing is an approval to carry on, not a
    /// licence to ping immediately.
    pub fn resume_parent_wakes(&self, run_id: &str, now_ms: i64) -> Result<bool, String> {
        let changed = self
            .lock_connection()?
            .execute(
                "UPDATE orchestration_parent_wakes
                 SET paused_at_ms = NULL, wakes_in_window = 0,
                     last_skip_reason = NULL, updated_at_ms = ?2
                 WHERE run_id = ?1",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(changed > 0)
    }

    /// Start this run's wake clock without spending any budget.
    ///
    /// Called the first time a run is seen with outstanding work. The anchor
    /// is what makes elapsed time measurable on later passes.
    ///
    /// `pending_mail_at_last_wake` is deliberately zero rather than the
    /// current count: mail that arrived before the anchor has provably not
    /// been briefed by this scheduler, so it must still be able to trigger a
    /// wake. The cost of being wrong is one extra turn in which the parent
    /// finds nothing to do. The cost of the opposite mistake is a report
    /// nobody ever reads.
    pub fn anchor_parent_wake(&self, run_id: &str, now_ms: i64) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "INSERT INTO orchestration_parent_wakes(
                   run_id, last_wake_at_ms, pending_mail_at_last_wake,
                   window_started_at_ms, wakes_in_window, last_skip_reason, updated_at_ms)
                 VALUES(?1, ?2, 0, ?2, 0, 'anchored', ?2)
                 ON CONFLICT(run_id) DO NOTHING",
                params![run_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// Note why a run was not woken.
    ///
    /// Only ever updates an existing row. A run that has never been woken has
    /// nothing worth explaining yet, and creating a row here would anchor its
    /// heartbeat to an arbitrary moment.
    pub fn record_parent_wake_skip(
        &self,
        run_id: &str,
        reason: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.lock_connection()?
            .execute(
                "UPDATE orchestration_parent_wakes
                 SET last_skip_reason = ?2, updated_at_ms = ?3 WHERE run_id = ?1",
                params![run_id, reason, now_ms],
            )
            .map_err(db_error)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
