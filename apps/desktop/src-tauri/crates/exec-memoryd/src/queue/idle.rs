//! What an idle queue worker waits for, so it never polls.
//!
//! The worker sleeps until the first of: a committed write (`DbHandle::queue_wake`), the earliest
//! `not_before` of a waiting sync job, the earliest lease expiry, or a long backstop that guards
//! against a writer outside this daemon. All times are whole Unix seconds, like the queue columns.

use std::sync::Arc;
use std::time::Duration;

use exec_memory_protocol::errors::MemoryProtocolError;
use rusqlite::Connection;
use tokio::sync::Notify;

use crate::shutdown::ShutdownSignal;

/// Longest the worker sleeps with nothing to wait for. The wake signal is the real trigger; this
/// only bounds the damage if some process other than this daemon ever writes the queue directly.
pub const BACKSTOP: Duration = Duration::from_secs(300);

/// Delay before retrying after the idle read itself failed. Bounded, so a broken read never spins.
pub const READ_RETRY: Duration = Duration::from_secs(5);

/// Delay before retrying when the plan promised work but leasing found none or failed.
pub const LEASE_RETRY: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IdlePlan {
    /// A sync job can be leased right now.
    pub eligible_now: bool,
    /// A lease has expired and must be reclaimed right now.
    pub reclaim_due: bool,
    /// The next future instant (Unix seconds) at which a waiting job or a lease needs attention.
    pub next_at: Option<i64>,
}

impl IdlePlan {
    pub fn has_work_now(&self) -> bool {
        self.eligible_now || self.reclaim_due
    }

    /// How long to sleep from `now`, never longer than the backstop.
    pub fn sleep_for(&self, now: i64) -> Duration {
        match self.next_at {
            Some(at) => Duration::from_secs(at.saturating_sub(now).max(0) as u64).min(BACKSTOP),
            None => BACKSTOP,
        }
    }
}

/// Read-only: three bounded index-friendly queries, safe beside an active writer under WAL.
pub fn plan(conn: &Connection, now: i64) -> Result<IdlePlan, MemoryProtocolError> {
    let internal = |error: rusqlite::Error| MemoryProtocolError::Internal(error.to_string());
    let eligible_now: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_queue
              WHERE work_kind IN ('reconcile_source', 'reindex')
                AND status IN ('queued', 'retry_wait') AND not_before <= ?1)",
            [now],
            |row| row.get(0),
        )
        .map_err(internal)?;
    let reclaim_due: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_queue
              WHERE status IN ('leased', 'running') AND lease_expiry <= ?1)",
            [now],
            |row| row.get(0),
        )
        .map_err(internal)?;
    let next_at: Option<i64> = conn
        .query_row(
            "SELECT MIN(at) FROM (
               SELECT not_before AS at FROM sync_queue
                WHERE work_kind IN ('reconcile_source', 'reindex')
                  AND status IN ('queued', 'retry_wait') AND not_before > ?1
               UNION ALL
               SELECT lease_expiry FROM sync_queue
                WHERE status IN ('leased', 'running') AND lease_expiry > ?1)",
            [now],
            |row| row.get(0),
        )
        .map_err(internal)?;
    Ok(IdlePlan {
        eligible_now,
        reclaim_due,
        next_at,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Woken {
    /// A write committed (or committed since the worker last looked).
    Write,
    /// The planned deadline arrived.
    Timer,
    Shutdown,
}

/// Sleep until a write, the deadline or shutdown. A permit stored by a write that committed before
/// this call is consumed immediately, which is what makes the wake lost-wakeup safe.
pub async fn wait(wake: &Arc<Notify>, shutdown: &mut ShutdownSignal, delay: Duration) -> Woken {
    tokio::select! {
        _ = shutdown.recv() => Woken::Shutdown,
        _ = wake.notified() => Woken::Write,
        _ = tokio::time::sleep(delay) => Woken::Timer,
    }
}
