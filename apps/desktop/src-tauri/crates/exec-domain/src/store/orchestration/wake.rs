//! Durable wake bookkeeping and the snapshot the scheduler decides from.
//!
//! The policy in [`crate::orchestration::wake`] is pure. This is the half
//! that remembers: when each parent was last woken, how much mail it had been
//! told about, and how much of its budget is spent. All of it survives a
//! restart, because a daemon that forgets its budget on every crash turns a
//! crash loop into a wake loop.

use rusqlite::params;

use super::super::{db_error, Store};
use crate::orchestration::wake::{ParentAvailability, WakeCounts, WakeInputs};

mod bookkeeping;
mod reseat;

pub use reseat::ReseatProfile;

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
       CASE WHEN parent.id IS NULL OR parent.deleted_at IS NOT NULL OR parent.state='closed'
            THEN 1 ELSE 0 END,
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
FROM runs AS run
LEFT JOIN conversations AS parent ON parent.id = run.parent_conversation_id
LEFT JOIN orchestration_parent_wakes AS wake ON wake.run_id = run.id
WHERE run.phase <> 'settled' AND run.parent_conversation_id IS NOT NULL
  -- File-control runs have a durable root worker and are scheduled through
  -- their direct-parent mailbox. Keeping them out of this legacy run-wide
  -- projection prevents a root from receiving grandchildren's raw updates.
  AND NOT EXISTS(
    SELECT 1
    FROM orchestration_workers AS control_root
    WHERE control_root.run_id = run.id
      AND control_root.parent_worker_id IS NULL
      AND control_root.role = 'orchestrator'
  )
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
                let parent_gone: bool = row.get(5)?;
                let pending_mail: i64 = row.get(6)?;
                let oldest_unread_mail_at_ms: Option<i64> = row.get(7)?;
                let working: i64 = row.get(8)?;
                let settled: i64 = row.get(9)?;
                let queued: i64 = row.get(10)?;
                let needs_parent: i64 = row.get(11)?;
                let stalled: i64 = row.get(12)?;
                let last_wake_at_ms: Option<i64> = row.get(13)?;
                let pending_mail_at_last_wake: Option<i64> = row.get(14)?;
                let autonomous_wakes: Option<i64> = row.get(15)?;
                let stalled_workers_at_last_wake: Option<i64> = row.get(16)?;
                let paused_at_ms: Option<i64> = row.get(17)?;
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
                        parent: if parent_gone {
                            ParentAvailability::Unavailable
                        } else {
                            availability(parent_state.as_deref())
                        },
                        parent_gone,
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
}

#[cfg(test)]
#[rustfmt::skip]
mod tests;
#[cfg(test)]
#[path = "wake/on_disk_reseat_tests.rs"]
mod on_disk_reseat_tests;
#[cfg(test)]
#[path = "wake/reseat_tests.rs"]
mod reseat_tests;
