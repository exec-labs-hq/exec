//! The limits a delegate call must stay inside, checked in the order a caller learns them.

use rusqlite::{params, Connection};

use super::gate::ensure_open;
use super::identity::Agent;
use super::inbox::pinned_unread_count;
use crate::orchestration::delegate::{DispatchPolicy, Entry};
use crate::orchestration::delegation_policy::{
    INBOX_BACKLOG_MAX, MAX_DELEGATION_DEPTH, MAX_RSI_WORKTREES_PER_COHORT, QUEUE_ROWS_PER_PARENT,
    QUEUE_ROWS_PER_RUN,
};
use crate::orchestration::refusal::ServiceRefusal;
use crate::orchestration::types::SwarmIsolation;
use crate::store::db_error;

pub(super) fn check(
    connection: &Connection,
    caller: &Agent,
    fresh: &[&Entry],
    policy: &DispatchPolicy,
) -> Result<(), ServiceRefusal> {
    ensure_open(connection, &caller.worker_id)?;
    depth(caller)?;
    worktrees(connection, caller, fresh, policy)?;
    budget(connection, caller, fresh.len())?;
    backlog(connection, caller)?;
    queue_bound(connection, caller, fresh.len())
}

fn depth(caller: &Agent) -> Result<(), ServiceRefusal> {
    if caller.path.depth() + 1 > MAX_DELEGATION_DEPTH {
        return Err(ServiceRefusal::new("depth_exceeded").with("maxDepth", MAX_DELEGATION_DEPTH));
    }
    Ok(())
}

/// Isolated worktrees: switched on, asked for by `/root` alone, and at most four at once.
fn worktrees(
    connection: &Connection,
    caller: &Agent,
    fresh: &[&Entry],
    policy: &DispatchPolicy,
) -> Result<(), ServiceRefusal> {
    let wanted = fresh
        .iter()
        .filter(|e| e.item.isolation == SwarmIsolation::Worktree)
        .count() as i64;
    if wanted == 0 {
        return Ok(());
    }
    if !policy.rsi_swarm_enabled {
        return Err(ServiceRefusal::new("rsi_swarm_disabled"));
    }
    if !caller.path.is_root() {
        return Err(ServiceRefusal::new("nested_worktree_not_allowed"));
    }
    let in_use: i64 = connection
        .query_row(
            "SELECT
               (SELECT COUNT(*) FROM orchestration_workers
                WHERE parent_worker_id = ?1 AND isolation = 'worktree' AND worktree_cleaned_at_ms IS NULL)
             + (SELECT COUNT(*) FROM orchestration_queued_requests
                WHERE parent_worker_id = ?1 AND isolation = 'worktree')",
            params![caller.worker_id],
            |r| r.get(0),
        )
        .map_err(db_error)?;
    if in_use + wanted > MAX_RSI_WORKTREES_PER_COHORT {
        return Err(ServiceRefusal::new("worktree_cohort_full")
            .with("max", MAX_RSI_WORKTREES_PER_COHORT)
            .with("inUse", in_use));
    }
    Ok(())
}

/// The Run's item budget counts each accepted item once, however it ends.
pub(super) fn budget_left(connection: &Connection, run_id: &str) -> Result<i64, String> {
    connection
        .query_row(
            "SELECT run.item_budget
                    - (SELECT COUNT(*) FROM orchestration_workers
                       WHERE run_id = run.id AND item_key IS NOT NULL)
                    - (SELECT COUNT(*) FROM orchestration_queued_requests
                       WHERE parent_run_id = run.id AND item_key IS NOT NULL)
             FROM runs AS run WHERE run.id = ?1",
            params![run_id],
            |r| r.get(0),
        )
        .map_err(db_error)
}

fn budget(connection: &Connection, caller: &Agent, fresh: usize) -> Result<(), ServiceRefusal> {
    let left = budget_left(connection, &caller.run_id)?;
    if fresh as i64 > left {
        return Err(ServiceRefusal::new("run_budget_exceeded").with("budgetLeft", left.max(0)));
    }
    Ok(())
}

/// An agent with a backlog of control messages reads them before it delegates more.
fn backlog(connection: &Connection, caller: &Agent) -> Result<(), ServiceRefusal> {
    if pinned_unread_count(connection, &caller.worker_id)? > INBOX_BACKLOG_MAX {
        return Err(ServiceRefusal::new("inbox_backlog"));
    }
    Ok(())
}

fn queue_bound(
    connection: &Connection,
    caller: &Agent,
    fresh: usize,
) -> Result<(), ServiceRefusal> {
    let (run, parent): (i64, i64) = connection
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(parent_worker_id = ?2), 0)
             FROM orchestration_queued_requests WHERE parent_run_id = ?1",
            params![caller.run_id, caller.worker_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(db_error)?;
    let fresh = fresh as i64;
    if run + fresh > QUEUE_ROWS_PER_RUN || parent + fresh > QUEUE_ROWS_PER_PARENT {
        return Err(ServiceRefusal::new("queue_full"));
    }
    Ok(())
}
