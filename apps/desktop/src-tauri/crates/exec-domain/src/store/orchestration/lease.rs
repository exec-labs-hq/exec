//! The one write lease per worktree, on a fence that only ever rises.
//!
//! `worktree_key` names the worktree: the thread id for the chat's own worktree,
//! or an isolated worker's `child_worktree_id`. A worker's lease has no expiry
//! and ends when the worker's processes are gone. A chat's lease is cooperative,
//! lapses after ten minutes, and is renewed by acquiring again.

use rusqlite::{params, Connection, OptionalExtension};

use super::super::db_error;
use crate::orchestration::delegation_policy::PARENT_LEASE_MS;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeaseKind {
    Worker,
    Parent,
}

impl LeaseKind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Worker => "worker",
            Self::Parent => "parent",
        }
    }
}

/// Who holds a worktree's lease.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Holder {
    pub worktree_key: String,
    pub worker_id: String,
    pub generation: i64,
    pub path: String,
    pub kind: LeaseKind,
    pub fence: i64,
    pub acquired_at_ms: i64,
    pub expires_at_ms: Option<i64>,
}

/// A lease that is held by someone else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Held(pub Holder);

/// Delete every parent lease that has lapsed, so a forgotten one never blocks work.
pub fn purge_lapsed(connection: &Connection, now_ms: i64) -> Result<(), String> {
    connection
        .execute(
            "DELETE FROM worktree_write_leases WHERE expires_at_ms IS NOT NULL AND expires_at_ms <= ?1",
            params![now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}

/// The holder of `worktree_key`, if its lease has not lapsed.
pub fn holder(
    connection: &Connection,
    worktree_key: &str,
    now_ms: i64,
) -> Result<Option<Holder>, String> {
    connection
        .query_row(
            "SELECT lease.holder_worker_id, lease.holder_generation, worker.path, lease.lease_kind,
                    lease.fence, lease.acquired_at_ms, lease.expires_at_ms
             FROM worktree_write_leases AS lease
             JOIN orchestration_workers AS worker ON worker.id = lease.holder_worker_id
             WHERE lease.worktree_key = ?1
               AND (lease.expires_at_ms IS NULL OR lease.expires_at_ms > ?2)",
            params![worktree_key, now_ms],
            |row| {
                let kind: String = row.get(3)?;
                Ok(Holder {
                    worktree_key: worktree_key.to_string(),
                    worker_id: row.get(0)?,
                    generation: row.get(1)?,
                    path: row.get(2)?,
                    kind: if kind == "parent" {
                        LeaseKind::Parent
                    } else {
                        LeaseKind::Worker
                    },
                    fence: row.get(4)?,
                    acquired_at_ms: row.get(5)?,
                    expires_at_ms: row.get(6)?,
                })
            },
        )
        .optional()
        .map_err(db_error)
}

/// Whether some holder owns the write lease for `worktree_key`.
pub fn lease_held(connection: &Connection, worktree_key: &str) -> Result<bool, String> {
    let held: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM worktree_write_leases WHERE worktree_key = ?1",
            params![worktree_key],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Ok(held.is_some())
}

/// Take a worker's lease on `worktree_key`, which must be free.
///
/// The worker must already have its row, which names the Run the lease belongs to.
pub fn acquire_lease(
    connection: &Connection,
    worktree_key: &str,
    worker_id: &str,
    generation: i64,
    now_ms: i64,
) -> Result<i64, String> {
    take(
        connection,
        worktree_key,
        worker_id,
        generation,
        LeaseKind::Worker,
        None,
        now_ms,
    )
}

fn take(
    connection: &Connection,
    worktree_key: &str,
    worker_id: &str,
    generation: i64,
    kind: LeaseKind,
    expires_at_ms: Option<i64>,
    now_ms: i64,
) -> Result<i64, String> {
    let fence: i64 = connection
        .query_row(
            "INSERT INTO worktree_write_lease_fences(worktree_key, last_fence, updated_at_ms)
             VALUES(?1, 1, ?2)
             ON CONFLICT(worktree_key) DO UPDATE
               SET last_fence = last_fence + 1, updated_at_ms = ?2
             RETURNING last_fence",
            params![worktree_key, now_ms],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let taken = connection
        .execute(
            "INSERT INTO worktree_write_leases(
               worktree_key, run_id, holder_worker_id, holder_generation, lease_kind, fence,
               acquired_at_ms, expires_at_ms
             ) SELECT ?1, run_id, id, ?3, ?4, ?5, ?6, ?7 FROM orchestration_workers WHERE id = ?2",
            params![
                worktree_key,
                worker_id,
                generation,
                kind.as_str(),
                fence,
                now_ms,
                expires_at_ms
            ],
        )
        .map_err(db_error)?;
    if taken != 1 {
        // Unreachable while every caller inserts the worker first. Fail loudly so
        // the caller's transaction rolls back the fence bump too.
        return Err("The worker that takes a write lease does not exist.".to_string());
    }
    Ok(fence)
}

/// A chat or lead takes the lease to edit files itself, or renews its own.
///
/// Held by anyone else it is refused with that holder, and never queued.
pub fn acquire_as_parent(
    connection: &Connection,
    worktree_key: &str,
    worker_id: &str,
    generation: i64,
    now_ms: i64,
) -> Result<Result<Holder, Held>, String> {
    purge_lapsed(connection, now_ms)?;
    if let Some(current) = holder(connection, worktree_key, now_ms)? {
        if current.worker_id != worker_id {
            return Ok(Err(Held(current)));
        }
        if current.kind == LeaseKind::Worker {
            return Ok(Ok(current));
        }
        // A parent lease is renewed in place, so its fence does not move.
        connection
            .execute(
                "UPDATE worktree_write_leases SET renewed_at_ms = ?2, expires_at_ms = ?3
                 WHERE worktree_key = ?1",
                params![worktree_key, now_ms, now_ms + PARENT_LEASE_MS],
            )
            .map_err(db_error)?;
    } else {
        take(
            connection,
            worktree_key,
            worker_id,
            generation,
            LeaseKind::Parent,
            Some(now_ms + PARENT_LEASE_MS),
            now_ms,
        )?;
    }
    let held = holder(connection, worktree_key, now_ms)?
        .ok_or_else(|| "The write lease was not taken.".to_string())?;
    Ok(Ok(held))
}

/// Release `worktree_key` if `worker_id` holds it. Returns who holds it now.
///
/// A release by anyone else is a no-op that reports the real holder.
pub fn release(
    connection: &Connection,
    worktree_key: &str,
    worker_id: &str,
    now_ms: i64,
) -> Result<Option<Holder>, String> {
    connection
        .execute(
            "DELETE FROM worktree_write_leases
             WHERE worktree_key = ?1 AND holder_worker_id = ?2",
            params![worktree_key, worker_id],
        )
        .map_err(db_error)?;
    holder(connection, worktree_key, now_ms)
}

/// Release every lease `worker_id` holds as a chat or lead, such as when its turn ends.
pub fn release_parent_leases(connection: &Connection, worker_id: &str) -> Result<usize, String> {
    connection
        .execute(
            "DELETE FROM worktree_write_leases
             WHERE holder_worker_id = ?1 AND lease_kind = 'parent'",
            params![worker_id],
        )
        .map_err(db_error)
}

#[cfg(test)]
#[path = "lease_tests.rs"]
mod tests;
