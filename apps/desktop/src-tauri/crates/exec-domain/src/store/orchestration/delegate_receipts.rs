//! A receipt for one admitted item, read from the rows it became.

use rusqlite::{params, Connection};

use super::dispatch_dependencies::dependencies;
use crate::orchestration::delegate::{Receipt, ReceiptState};
use crate::orchestration::dispatcher::DependencyState;
use crate::orchestration::role_snapshot::RoleSnapshot;
use crate::orchestration::types::SwarmIsolation;
use crate::store::db_error;
use crate::store::orchestration::InterfaceMode;

/// Why a queued item waits, when the dispatcher said.
pub(super) struct Wait {
    pub reason: &'static str,
    pub on: Option<String>,
}

/// The receipt of an item that already has a worker.
///
/// An item that failed before it ever started reads back as `refused` with the
/// code, so a replay of a call tells the truth about it.
pub(super) fn of_worker(connection: &Connection, worker_id: &str) -> Result<Receipt, String> {
    connection
        .query_row(
            "SELECT worker.name, worker.path, worker.isolation, worker.child_worktree_id,
                    worker.port_offset, worker.base_commit_sha, worker.role_source, worker.role_name,
                    attempt.interface_mode, attempt.state, attempt.failure_code, attempt.started_at_ms
             FROM orchestration_workers AS worker
             JOIN orchestration_worker_attempts AS attempt
               ON attempt.worker_id = worker.id AND attempt.generation = 1
             WHERE worker.id = ?1",
            params![worker_id],
            |r| {
                let never_ran = r.get::<_, String>(9)? == "failed" && r.get::<_, Option<i64>>(11)?.is_none();
                let isolation: String = r.get(2)?;
                Ok(Receipt {
                    name: r.get(0)?,
                    path: r.get(1)?,
                    worker_id: worker_id.to_string(),
                    mode: Some(InterfaceMode::parse(&r.get::<_, String>(8)?)),
                    isolation: SwarmIsolation::parse(&isolation).unwrap_or(SwarmIsolation::Shared),
                    worktree_id: r.get(3)?,
                    port_offset: r.get(4)?,
                    base_commit_sha: r.get(5)?,
                    role_source: r.get(6)?,
                    role_name: r.get(7)?,
                    state: if never_ran { ReceiptState::Refused } else { ReceiptState::Starting },
                    queue_position: None,
                    reason_code: if never_ran { r.get(10)? } else { None },
                    waiting_on: None,
                })
            },
        )
        .map_err(db_error)
}

/// The receipt of an item still in the queue.
pub(super) fn of_queued(
    connection: &Connection,
    queue_id: &str,
    wait: Option<Wait>,
) -> Result<Receipt, String> {
    let (name, parent_id, parent_path, isolation, base, source, snapshot, depends_on): (
        Option<String>,
        String,
        String,
        String,
        Option<String>,
        String,
        String,
        String,
    ) = connection
        .query_row(
            "SELECT queued.name, queued.parent_worker_id, parent.path, queued.isolation,
                    queued.base_commit_sha, queued.role_source, queued.role_snapshot_json,
                    queued.depends_on_json
             FROM orchestration_queued_requests AS queued
             JOIN orchestration_workers AS parent ON parent.id = queued.parent_worker_id
             WHERE queued.queue_id = ?1",
            params![queue_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            },
        )
        .map_err(db_error)?;
    let role = RoleSnapshot::from_json(&snapshot)?;
    let names: Vec<String> = serde_json::from_str(&depends_on).map_err(|e| e.to_string())?;
    let pending = dependencies(connection, &parent_id, &names)?
        .into_iter()
        .find(|d| d.state == DependencyState::Pending);
    let (state, reason_code, waiting_on) = match (pending, wait) {
        (Some(dependency), _) => (
            ReceiptState::Blocked,
            Some("dependency_pending".to_string()),
            Some(dependency.path),
        ),
        (None, Some(wait)) => (ReceiptState::Queued, Some(wait.reason.to_string()), wait.on),
        (None, None) => (ReceiptState::Queued, None, None),
    };
    let name = name.unwrap_or_else(|| queue_id.to_string());
    let isolation = SwarmIsolation::parse(&isolation).unwrap_or(SwarmIsolation::Shared);
    Ok(Receipt {
        path: format!("{parent_path}/{name}"),
        name,
        worker_id: queue_id.to_string(),
        mode: role
            .candidates
            .first()
            .map(|c| InterfaceMode::parse(&c.mode)),
        isolation,
        worktree_id: None,
        port_offset: None,
        base_commit_sha: base,
        role_source: source,
        role_name: role.name,
        state,
        queue_position: Some(queue_position(connection, &parent_id, queue_id)?),
        reason_code,
        waiting_on,
    })
}

/// 1 for the item that will be considered first among its parent's queued items.
fn queue_position(connection: &Connection, parent_id: &str, queue_id: &str) -> Result<i64, String> {
    connection
        .query_row(
            "SELECT COUNT(*) FROM orchestration_queued_requests AS other
             JOIN orchestration_queued_requests AS this ON this.queue_id = ?2
             WHERE other.parent_worker_id = ?1
               AND (other.created_at_ms, other.queue_id) <= (this.created_at_ms, this.queue_id)",
            params![parent_id, queue_id],
            |r| r.get(0),
        )
        .map_err(db_error)
}
