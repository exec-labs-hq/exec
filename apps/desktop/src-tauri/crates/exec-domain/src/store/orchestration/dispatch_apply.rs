//! One dispatcher pass for a Run, and what each decision does to the ledger.
//!
//! The dispatcher only decides. This applies its decisions inside the caller's
//! transaction, so a start, its write lease, and its notice commit together.

use rusqlite::{Connection, TransactionBehavior};

use super::dispatch_queue::{delete as delete_queued, read as read_queued, Queued};
use super::dispatch_snapshot::build;
use super::identity::agent_by_id;
use super::lease::acquire_lease;
use super::system_message::{post, Notice};
use super::worker_rows::{free_port_offset, insert, worktree_id_for, Fate, NewWorker};
use crate::orchestration::delegate::DispatchPolicy;
use crate::orchestration::dispatcher::{next, Decision, DependencyInput, FailCode};
use crate::orchestration::message::SystemEvent;
use crate::orchestration::role_snapshot::{RoleSnapshot, RoleSource, SnapshotCandidate};
use crate::orchestration::types::SwarmIsolation;
use crate::store::orchestration::MutationCapability;
use crate::store::{db_error, Store};

impl Store {
    /// [`run_pass`] in its own write transaction.
    pub fn orchestration_dispatch(
        &self,
        run_id: &str,
        policy: &DispatchPolicy,
        now_ms: i64,
    ) -> Result<Vec<Decision>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let decisions = run_pass(&transaction, run_id, policy, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(decisions)
    }
}

/// Decide what starts, waits, or can never run in `run_id`, and apply it.
///
/// Returns every decision so the caller can say why an item waits.
pub fn run_pass(
    connection: &Connection,
    run_id: &str,
    policy: &DispatchPolicy,
    now_ms: i64,
) -> Result<Vec<Decision>, String> {
    if !crate::store::mcp_clients::fence_run(connection, run_id, now_ms)? {
        return Ok(Vec::new());
    }
    let (snapshot, capacity) = build(connection, run_id, policy, now_ms)?;
    let decisions = next(&snapshot, &capacity);
    for decision in &decisions {
        match decision {
            Decision::Start {
                queue_id,
                isolation,
                worktree_key,
                dependency_inputs,
            } => start(
                connection,
                run_id,
                queue_id,
                *isolation,
                worktree_key,
                dependency_inputs,
                now_ms,
            )?,
            Decision::Fail { queue_id, code } => fail(connection, run_id, queue_id, *code, now_ms)?,
            Decision::Block { .. } => {}
        }
    }
    Ok(decisions)
}

fn start(
    connection: &Connection,
    run_id: &str,
    queue_id: &str,
    isolation: SwarmIsolation,
    worktree_key: &str,
    dependency_inputs: &[DependencyInput],
    now_ms: i64,
) -> Result<(), String> {
    let queued = read_queued(connection, queue_id)?;
    let role = RoleSnapshot::from_json(&queued.role_snapshot_json)?;
    let parent =
        agent_by_id(connection, &queued.parent_worker_id)?.ok_or("A queued item has no parent.")?;
    let name = queued
        .name
        .clone()
        .unwrap_or_else(|| queued.queue_id.clone());
    let path = format!("{}/{name}", parent.path.as_str());
    let child_worktree_id = worktree_id_for(isolation, queue_id);
    let port_offset = match isolation {
        SwarmIsolation::Worktree => Some(
            free_port_offset(connection, run_id)?
                .ok_or("No port offset is free for another isolated worktree.")?,
        ),
        SwarmIsolation::Shared => None,
    };
    insert(
        connection,
        &new_worker(
            &queued,
            run_id,
            &name,
            &path,
            &role,
            child_worktree_id.as_deref(),
            port_offset,
            dependency_inputs,
            now_ms,
        ),
        &Fate::Starting,
    )?;
    // An isolated worker always writes in its own worktree. A shared one writes in
    // its parent's, so it needs the lease only if it may change files.
    if isolation == SwarmIsolation::Worktree || role.mutation.is_mutating() {
        acquire_lease(connection, worktree_key, queue_id, 1, now_ms)?;
    }
    delete_queued(connection, queue_id)?;
    post(
        connection,
        &Notice {
            run_id,
            to_worker_id: &parent.worker_id,
            to_path: parent.path.as_str(),
            about_worker_id: queue_id,
            event: SystemEvent::Started,
            text: &format!("{path} started."),
            key: &format!("started:{queue_id}:1"),
            now_ms,
        },
    )
}

fn fail(
    connection: &Connection,
    run_id: &str,
    queue_id: &str,
    code: FailCode,
    now_ms: i64,
) -> Result<(), String> {
    let reason = format!("could not run: {}", code.code());
    end_unstarted(
        connection,
        run_id,
        queue_id,
        &Fate::Failed(code.code()),
        &reason,
        now_ms,
    )
}

/// Cancel a queued item. It stays on record as stopped, so the Run's budget is
/// not refunded and a sibling waiting on it learns it will never finish.
pub(super) fn cancel_queued(
    connection: &Connection,
    run_id: &str,
    queue_id: &str,
    now_ms: i64,
) -> Result<(), String> {
    end_unstarted(
        connection,
        run_id,
        queue_id,
        &Fate::Stopped("stopped"),
        "was stopped before it started",
        now_ms,
    )
}

/// A queued item that ends without ever starting: it becomes a worker that is
/// already over, with its reason, and its parent is told.
fn end_unstarted(
    connection: &Connection,
    run_id: &str,
    queue_id: &str,
    fate: &Fate<'_>,
    reason: &str,
    now_ms: i64,
) -> Result<(), String> {
    let queued = read_queued(connection, queue_id)?;
    let role = match RoleSnapshot::from_json(&queued.role_snapshot_json) {
        Ok(role) => role,
        // A Stop must still end work whose stored role is unreadable. The record keeps
        // the original text and gets the least authority, and it never starts.
        Err(_) if matches!(fate, Fate::Stopped(_)) => stop_only_role(),
        Err(error) => return Err(error),
    };
    let parent =
        agent_by_id(connection, &queued.parent_worker_id)?.ok_or("A queued item has no parent.")?;
    let name = queued
        .name
        .clone()
        .unwrap_or_else(|| queued.queue_id.clone());
    let path = format!("{}/{name}", parent.path.as_str());
    insert(
        connection,
        &new_worker(
            &queued,
            run_id,
            &name,
            &path,
            &role,
            None,
            None,
            &[],
            now_ms,
        ),
        fate,
    )?;
    delete_queued(connection, queue_id)?;
    post(
        connection,
        &Notice {
            run_id,
            to_worker_id: &parent.worker_id,
            to_path: parent.path.as_str(),
            about_worker_id: queue_id,
            event: SystemEvent::Settled,
            text: &format!("{path} {reason}."),
            key: &format!("settled:{queue_id}:1"),
            now_ms,
        },
    )
}

/// Read-only, shared, non-delegating: it can be recorded as stopped, never run.
fn stop_only_role() -> RoleSnapshot {
    RoleSnapshot {
        source: RoleSource::Adhoc,
        role_id: "unreadable_role".to_string(),
        slug: "unreadable-role".to_string(),
        name: "Unreadable role".to_string(),
        summary: String::new(),
        instructions: String::new(),
        mutation: MutationCapability::ReadOnly,
        isolation: SwarmIsolation::Shared,
        base_commit_sha: None,
        planner: false,
        can_delegate: false,
        skill_body: None,
        // Only the ended attempt row needs a candidate; a stopped item is never launched.
        candidates: vec![SnapshotCandidate {
            position: 0,
            mode: "managed".to_string(),
            agent: "unknown".to_string(),
            model: None,
            effort: None,
        }],
    }
}

#[allow(clippy::too_many_arguments)]
fn new_worker<'a>(
    queued: &'a Queued,
    run_id: &'a str,
    name: &'a str,
    path: &'a str,
    role: &'a RoleSnapshot,
    child_worktree_id: Option<&'a str>,
    port_offset: Option<i64>,
    dependency_inputs: &'a [DependencyInput],
    now_ms: i64,
) -> NewWorker<'a> {
    NewWorker {
        id: &queued.queue_id,
        run_id,
        parent_worker_id: &queued.parent_worker_id,
        name,
        path,
        title: &queued.title,
        task: &queued.task,
        role,
        role_snapshot_json: &queued.role_snapshot_json,
        item_key: queued.item_key.as_deref(),
        request_sha256: queued.request_sha256.as_deref(),
        base_commit_sha: queued.base_commit_sha.as_deref(),
        child_worktree_id,
        port_offset,
        dependency_inputs,
        now_ms,
    }
}
