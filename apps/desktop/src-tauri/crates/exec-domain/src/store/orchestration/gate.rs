//! The gate of one parent: closing lead A's admission never closes lead B's.
//!
//! A parent that has sent its result, or is being stopped, admits no more
//! children, and neither does anything below a closed parent. The Run's own
//! gate (`child_gate`) still closes for the final settlement of the whole Run.
//! Admission and a close are both immediate transactions, so exactly one wins.

use rusqlite::{params, Connection};

use super::super::db_error;
use crate::orchestration::address::AgentPath;
use crate::orchestration::refusal::ServiceRefusal;

/// What still belongs to one parent's subtree.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Outstanding {
    pub queued: i64,
    pub live: i64,
}

impl Outstanding {
    pub fn is_idle(self) -> bool {
        self.queued + self.live == 0
    }
}

/// Refuse with `parent_closed` when the parent, anything above it, or the Run is closed.
pub fn ensure_open(connection: &Connection, parent_worker_id: &str) -> Result<(), ServiceRefusal> {
    let (run_id, path): (String, String) = connection
        .query_row(
            "SELECT run_id, path FROM orchestration_workers WHERE id = ?1",
            params![parent_worker_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_error)?;
    let mut paths = vec![path.clone()];
    let mut above = AgentPath::parse(&path).ok().and_then(|p| p.parent());
    while let Some(ancestor) = above {
        paths.push(ancestor.as_str().to_string());
        above = ancestor.parent();
    }
    let closed_above: i64 = connection
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM orchestration_workers
                 WHERE run_id = ?1 AND children_closed_at_ms IS NOT NULL AND path IN ({})",
                vec!["?"; paths.len()].join(",")
            ),
            rusqlite::params_from_iter(std::iter::once(run_id.clone()).chain(paths)),
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let run_closed: bool = connection
        .query_row(
            "SELECT children_closed_at_ms IS NOT NULL OR phase = 'settled' FROM runs WHERE id = ?1",
            params![run_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if closed_above > 0 || run_closed {
        return Err(ServiceRefusal::new("parent_closed"));
    }
    Ok(())
}

/// Close `worker_id`'s own gate. Only this worker's subtree is affected.
pub fn close(connection: &Connection, worker_id: &str, now_ms: i64) -> Result<(), String> {
    connection
        .execute(
            "UPDATE orchestration_workers
             SET children_closed_at_ms = COALESCE(children_closed_at_ms, ?2)
             WHERE id = ?1",
            params![worker_id, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}

/// Queued rows and live attempts at or below `path`, found by one indexed range.
pub fn outstanding(
    connection: &Connection,
    run_id: &str,
    path: &str,
) -> Result<Outstanding, String> {
    let count = |sql: &str| -> Result<i64, String> {
        connection
            .query_row(sql, params![run_id, path], |row| row.get(0))
            .map_err(db_error)
    };
    Ok(Outstanding {
        queued: count(
            "SELECT COUNT(*) FROM orchestration_queued_requests AS queued
             JOIN orchestration_workers AS parent ON parent.id = queued.parent_worker_id
             WHERE parent.run_id = ?1
               AND (parent.path = ?2 OR (parent.path > ?2 || '/' AND parent.path < ?2 || '0'))",
        )?,
        live: count(
            "SELECT COUNT(*) FROM orchestration_workers AS worker
             JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id = worker.id AND attempt.generation = worker.current_generation
             WHERE worker.run_id = ?1 AND worker.path > ?2 || '/' AND worker.path < ?2 || '0'
               AND attempt.state IN ('admitting', 'running')",
        )?,
    })
}

#[cfg(test)]
#[path = "gate_tests.rs"]
mod tests;
