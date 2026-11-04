//! What the ledger says right now, as the dispatcher's input.
//!
//! One Run at a time, so the dispatcher can share running spots fairly across
//! the parents in it. Every query is one indexed read, and a parent contributes
//! at most [`CANDIDATES_PER_PARENT`] rows however long its queue is.

use std::collections::BTreeMap;

use rusqlite::{params, Connection};

use super::dispatch_dependencies::dependencies;
use super::identity::{agent_by_id, Agent};
use super::lease::purge_lapsed;
use super::session_budget::host_session_room;
use crate::orchestration::delegate::DispatchPolicy;
use crate::orchestration::delegation_policy::{
    MAX_RSI_WORKTREES_PER_COHORT, MAX_WORKTREE_DEPTH, PARENT_WINDOW_DEFAULT, PARENT_WINDOW_MAX,
    QUEUE_DEADLINE_MS, WAITING_AGENTS_MAX,
};
use crate::orchestration::dispatcher::{Capacity, QueuedRow, Snapshot};
use crate::orchestration::role_snapshot::RoleSnapshot;
use crate::orchestration::types::SwarmIsolation;
use crate::store::db_error;
use crate::store::orchestration::MutationCapability;

/// Rows one parent offers a pass. The rest wait their turn, so one pass never
/// reads a 2,000 row queue to start a handful.
const CANDIDATES_PER_PARENT: i64 = 64;

/// Queued rows whose dependencies are all settled, or one of which has already
/// failed. A row still waiting on a dependency has nothing to decide yet.
const CANDIDATES: &str = "
  SELECT queued.queue_id, queued.name, queued.created_at_ms, queued.isolation, queued.depends_on_json,
         queued.role_snapshot_json, parent.id, parent.path
  FROM (
    SELECT row.*, ROW_NUMBER() OVER (PARTITION BY row.parent_worker_id
                                     ORDER BY row.created_at_ms, row.queue_id) AS position
    FROM orchestration_queued_requests AS row
    WHERE row.parent_run_id = ?1
      AND (NOT EXISTS (
             SELECT 1 FROM json_each(row.depends_on_json) AS dependency
             WHERE NOT EXISTS (
               SELECT 1 FROM orchestration_workers AS sibling
               WHERE sibling.parent_worker_id = row.parent_worker_id
                 AND sibling.name = dependency.value
                 AND sibling.state IN ('completed', 'failed', 'stopped')))
           OR EXISTS (
             SELECT 1 FROM json_each(row.depends_on_json) AS dependency
             JOIN orchestration_workers AS sibling
               ON sibling.parent_worker_id = row.parent_worker_id AND sibling.name = dependency.value
             WHERE sibling.state IN ('failed', 'stopped')))
  ) AS queued
  JOIN orchestration_workers AS parent ON parent.id = queued.parent_worker_id
  WHERE queued.position <= ?2
  ORDER BY queued.created_at_ms, queued.queue_id";

pub(super) fn build(
    connection: &Connection,
    run_id: &str,
    policy: &DispatchPolicy,
    now_ms: i64,
) -> Result<(Snapshot, Capacity), String> {
    purge_lapsed(connection, now_ms)?;
    let (user_id, thread_id): (String, Option<String>) = connection
        .query_row(
            "SELECT user_id, thread_id FROM runs WHERE id = ?1",
            params![run_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(db_error)?;
    let snapshot = Snapshot {
        rows: rows(connection, run_id, thread_id.as_deref())?,
        lease_holders: lease_holders(connection, run_id)?,
        active_children_by_parent: active_children(connection, run_id)?,
        window_by_parent: windows(connection, run_id)?,
        active_rsi_by_parent: rsi_worktrees(connection, run_id)?,
        rsi_swarm_enabled: policy.rsi_swarm_enabled,
        now_ms,
    };
    let (running, waiting) = machine_load(connection, &user_id)?;
    let session_room = host_session_room(connection, &user_id, policy.loaded_sessions.as_deref())?;
    let capacity = Capacity {
        global_free: free(policy.machine_running_ceiling, running),
        session_free: free(session_room, 0),
        waiting_free: free(WAITING_AGENTS_MAX, waiting),
        per_parent_window: PARENT_WINDOW_DEFAULT,
        max_rsi_worktrees_per_parent: MAX_RSI_WORKTREES_PER_COHORT as u32,
        provider_free: BTreeMap::new(),
        max_worktree_depth: MAX_WORKTREE_DEPTH,
    };
    Ok((snapshot, capacity))
}

fn free(limit: i64, used: i64) -> u32 {
    u32::try_from((limit - used).max(0)).unwrap_or(u32::MAX)
}

struct Candidate {
    queue_id: String,
    name: Option<String>,
    enqueued_at_ms: i64,
    isolation: String,
    depends_on: String,
    role_snapshot: String,
    parent_id: String,
    parent_path: String,
}

/// `thread_id` is the chat's own worktree: a parent working anywhere else is
/// inside an isolated worktree.
fn rows(
    connection: &Connection,
    run_id: &str,
    thread_id: Option<&str>,
) -> Result<Vec<QueuedRow>, String> {
    let candidates: Vec<Candidate> = connection
        .prepare(CANDIDATES)
        .map_err(db_error)?
        .query_map(params![run_id, CANDIDATES_PER_PARENT], |r| {
            Ok(Candidate {
                queue_id: r.get(0)?,
                name: r.get(1)?,
                enqueued_at_ms: r.get(2)?,
                isolation: r.get(3)?,
                depends_on: r.get(4)?,
                role_snapshot: r.get(5)?,
                parent_id: r.get(6)?,
                parent_path: r.get(7)?,
            })
        })
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)?;
    let mut parents: BTreeMap<String, Agent> = BTreeMap::new();
    let mut rows = Vec::new();
    for candidate in candidates {
        if !parents.contains_key(&candidate.parent_id) {
            let parent = agent_by_id(connection, &candidate.parent_id)?
                .ok_or("The parent of a queued item is gone.")?;
            parents.insert(candidate.parent_id.clone(), parent);
        }
        let parent = &parents[&candidate.parent_id];
        let role = RoleSnapshot::from_json(&candidate.role_snapshot)?;
        let names: Vec<String> =
            serde_json::from_str(&candidate.depends_on).map_err(|e| e.to_string())?;
        let deadline_at_ms = if names.is_empty() {
            candidate.enqueued_at_ms.saturating_add(QUEUE_DEADLINE_MS)
        } else {
            super::personal_deadline::deadline_at_ms(
                connection,
                run_id,
                &candidate.parent_id,
                &candidate.depends_on,
                candidate.enqueued_at_ms,
            )?
        };
        let name = candidate.name.as_deref().unwrap_or(&candidate.queue_id);
        rows.push(QueuedRow {
            path: format!("{}/{name}", candidate.parent_path),
            enqueued_at_ms: candidate.enqueued_at_ms,
            deadline_at_ms,
            isolation: SwarmIsolation::parse(&candidate.isolation)
                .ok_or("A queued item has an unknown isolation.")?,
            mutating: role.mutation == MutationCapability::Mutating,
            coordinator: role.can_delegate,
            wake: false,
            // The preferred candidate decides: a terminal-first row starts without a Host session.
            needs_session: role.candidates.first().is_some_and(|c| c.mode == "managed"),
            harness: role
                .candidates
                .first()
                .map(|c| c.agent.clone())
                .unwrap_or_default(),
            caller_worktree_depth: i64::from(Some(parent.worktree_key.as_str()) != thread_id),
            caller_worktree_key: parent.worktree_key.clone(),
            dependencies: dependencies(connection, &candidate.parent_id, &names)?,
            parent_path: candidate.parent_path,
            queue_id: candidate.queue_id,
        });
    }
    Ok(rows)
}

fn lease_holders(
    connection: &Connection,
    run_id: &str,
) -> Result<BTreeMap<String, String>, String> {
    pairs(
        connection,
        "SELECT lease.worktree_key, worker.path FROM worktree_write_leases AS lease
         JOIN orchestration_workers AS worker ON worker.id = lease.holder_worker_id
         WHERE lease.worktree_key IN (
           SELECT parent.child_worktree_id FROM orchestration_workers AS parent WHERE parent.run_id = ?1
           UNION SELECT run.thread_id FROM runs AS run WHERE run.id = ?1)",
        run_id,
    )
    .map(|rows| rows.into_iter().collect())
}

fn pairs(
    connection: &Connection,
    sql: &str,
    run_id: &str,
) -> Result<Vec<(String, String)>, String> {
    connection
        .prepare(sql)
        .map_err(db_error)?
        .query_map(params![run_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)
}

/// Children that take a running spot: their turn is executing or finishing.
pub(super) fn active_children(
    connection: &Connection,
    run_id: &str,
) -> Result<BTreeMap<String, u32>, String> {
    let counts: Vec<(String, i64)> = connection
        .prepare(
            "SELECT parent.path, COUNT(*) FROM orchestration_workers AS child
             JOIN orchestration_workers AS parent ON parent.id = child.parent_worker_id
             JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id = child.id AND attempt.generation = child.current_generation
             WHERE child.run_id = ?1 AND attempt.state IN ('admitting', 'running')
               AND child.turn_phase IN ('running', 'settling')
             GROUP BY parent.path",
        )
        .map_err(db_error)?
        .query_map(params![run_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)?;
    Ok(counts
        .into_iter()
        .map(|(path, count)| (path, u32::try_from(count).unwrap_or(u32::MAX)))
        .collect())
}

pub(super) fn windows(
    connection: &Connection,
    run_id: &str,
) -> Result<BTreeMap<String, u32>, String> {
    let rows: Vec<(String, i64)> = connection
        .prepare("SELECT path, max_active FROM orchestration_workers WHERE run_id = ?1 AND max_active IS NOT NULL")
        .map_err(db_error)?
        .query_map(params![run_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)?;
    Ok(rows
        .into_iter()
        .map(|(path, window)| {
            (
                path,
                u32::try_from(window)
                    .unwrap_or(1)
                    .clamp(1, PARENT_WINDOW_MAX),
            )
        })
        .collect())
}

/// Isolated worktrees still on disk for each parent, a settled winner's included.
pub(super) fn rsi_worktrees(
    connection: &Connection,
    run_id: &str,
) -> Result<BTreeMap<String, Vec<String>>, String> {
    let mut by_parent: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (parent, child) in pairs(
        connection,
        "SELECT parent.path, child.path FROM orchestration_workers AS child
         JOIN orchestration_workers AS parent ON parent.id = child.parent_worker_id
         WHERE child.run_id = ?1 AND child.isolation = 'worktree' AND child.worktree_cleaned_at_ms IS NULL
         ORDER BY child.created_at_ms",
        run_id,
    )? {
        by_parent.entry(parent).or_default().push(child);
    }
    Ok(by_parent)
}

/// Agents running and agents waiting on this machine for one person.
pub(super) fn machine_load(connection: &Connection, user_id: &str) -> Result<(i64, i64), String> {
    connection
        .query_row(
            "SELECT COALESCE(SUM(worker.turn_phase IN ('running', 'settling')), 0),
                    COALESCE(SUM(worker.turn_phase IN ('waiting', 'idle')), 0)
             FROM orchestration_workers AS worker
             JOIN runs AS run ON run.id = worker.run_id
             JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id = worker.id AND attempt.generation = worker.current_generation
             WHERE run.user_id = ?1 AND attempt.state IN ('admitting', 'running')
               AND worker.parent_worker_id IS NOT NULL",
            params![user_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(db_error)
}
