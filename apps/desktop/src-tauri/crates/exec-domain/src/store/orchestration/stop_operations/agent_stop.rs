//! T4: a lead stops or interrupts something below it.
//!
//! The intent is committed before the runtime is touched, and the daemon's stop
//! sweeper repeats the teardown until every target has ended, so a restart
//! finishes the stop and never loses it. This module is the ledger half.

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use super::operations::{any_pending_target, insert_operation, pending_operation_for_target};
use super::records::OperationInsert;
use super::tree::{active_targets, scope_rows};
use super::{StopOperationCause, StopScope, StopTarget};
use crate::orchestration::address::AgentPath;
use crate::orchestration::delegation_policy::READBACK_MS;
use crate::orchestration::message::SystemEvent;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::mcp_capabilities::downgrade_to_readback;
use crate::store::orchestration::delegate_prepare::delegating_caller;
use crate::store::orchestration::dispatch_apply::cancel_queued;
use crate::store::orchestration::gate::close as close_gate;
use crate::store::orchestration::identity::{agent_by_path, Agent};
use crate::store::orchestration::system_message::{post, Notice};
use crate::store::{db_error, Store};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopMode {
    /// End the target and everything below it.
    Stop,
    /// End only the target's current turn and keep it, and its worktree, available.
    Interrupt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopState {
    /// The stop is committed and the sweeper is tearing the targets down.
    Stopping,
    /// There was nothing still running to stop.
    Stopped,
    Interrupted,
}

impl StopState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stopping => "stopping",
            Self::Stopped => "stopped",
            Self::Interrupted => "interrupted",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentStop {
    pub state: StopState,
    pub operation_id: Option<String>,
    /// Running agents being stopped, plus queued items cancelled.
    pub affected: i64,
    pub targets: Vec<StopTarget>,
}

impl Store {
    pub fn orchestration_stop(
        &self,
        conversation_id: &str,
        target_path: &str,
        mode: StopMode,
        now_ms: i64,
    ) -> Result<AgentStop, ServiceRefusal> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let caller = delegating_caller(&transaction, conversation_id)?;
        let target = descendant(&transaction, &caller, target_path)?;
        let stop = match mode {
            StopMode::Stop => {
                let discarded = discard_worktrees_below(&transaction, &target, now_ms)?;
                let mut stop = stop_subtree(&transaction, &target, now_ms)?;
                stop.affected += discarded;
                stop
            }
            StopMode::Interrupt => interrupt(&transaction, &caller, &target, now_ms)?,
        };
        transaction.commit().map_err(db_error)?;
        Ok(stop)
    }
}

/// The agent at `path`, if it is strictly below `caller`.
fn descendant(
    connection: &Connection,
    caller: &Agent,
    path: &str,
) -> Result<Agent, ServiceRefusal> {
    let target = AgentPath::parse(path).map_err(|_| ServiceRefusal::invalid_argument("target"))?;
    if target == caller.path {
        return Err(ServiceRefusal::new("cannot_stop_self"));
    }
    if !caller.path.is_ancestor_of(&target) {
        return Err(ServiceRefusal::new("not_your_descendant"));
    }
    agent_by_path(connection, &caller.run_id, &target)?
        .ok_or_else(|| ServiceRefusal::new("not_found"))
}

/// Stop `target` and everything below it. Also how a promotion ends a cohort.
pub(in crate::store::orchestration) fn stop_subtree(
    connection: &Connection,
    target: &Agent,
    now_ms: i64,
) -> Result<AgentStop, ServiceRefusal> {
    let cancelled = cancel_queued_below(connection, target, now_ms)?;
    let scope = if target.path.is_root() {
        StopScope::Run
    } else {
        StopScope::Branch
    };
    let rows = scope_rows(connection, &target.run_id, &target.worker_id, scope)?;
    let targets = active_targets(&rows);
    if targets.is_empty() {
        return Ok(AgentStop {
            state: StopState::Stopped,
            operation_id: None,
            affected: cancelled,
            targets,
        });
    }
    close_gate(connection, &target.worker_id, now_ms)?;
    let operation_id = match pending_operation_for_target(
        connection,
        &target.run_id,
        &target.worker_id,
        target.generation,
    )? {
        Some(existing) => Some(existing),
        // Another stop already covers some of these: they are stopping, and a second
        // operation over the same targets would only repeat its teardown.
        None if any_pending_target(connection, &targets)? => None,
        None => Some(insert_operation(
            connection,
            &OperationInsert {
                run_id: &target.run_id,
                target_worker_id: &target.worker_id,
                target_generation: target.generation,
                scope,
                cause: StopOperationCause::UserStopped,
                targets: &targets,
                now_ms,
            },
        )?),
    };
    for stop in &targets {
        end_turn(connection, stop, now_ms)?;
    }
    Ok(AgentStop {
        state: StopState::Stopping,
        operation_id,
        affected: targets.len() as i64 + cancelled,
        targets,
    })
}

/// The target is going away: its turn is settling and its tools can only read back.
fn end_turn(connection: &Connection, stop: &StopTarget, now_ms: i64) -> Result<(), String> {
    connection
        .execute(
            "UPDATE orchestration_workers SET turn_phase = 'settling', updated_at_ms = ?3
             WHERE id = ?1 AND current_generation = ?2",
            params![stop.worker_id, stop.generation, now_ms],
        )
        .map_err(db_error)?;
    let conversation: Option<String> = connection
        .query_row(
            "SELECT child_conversation_id FROM orchestration_worker_attempts
             WHERE worker_id = ?1 AND generation = ?2",
            params![stop.worker_id, stop.generation],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)?
        .flatten();
    if let Some(conversation) = conversation {
        downgrade_to_readback(connection, &conversation, now_ms + READBACK_MS)?;
    }
    Ok(())
}

/// Items the target (or anything below it) queued never start.
fn cancel_queued_below(
    connection: &Connection,
    target: &Agent,
    now_ms: i64,
) -> Result<i64, String> {
    let path = target.path.as_str();
    let ids: Vec<String> = connection
        .prepare(
            "SELECT queued.queue_id FROM orchestration_queued_requests AS queued
             JOIN orchestration_workers AS parent ON parent.id = queued.parent_worker_id
             WHERE parent.run_id = ?1
               AND (?2 = '/root' OR parent.path = ?2 OR (parent.path > ?2 || '/' AND parent.path < ?2 || '0'))
             ORDER BY queued.created_at_ms, queued.queue_id",
        )
        .map_err(db_error)?
        .query_map(params![target.run_id, path], |r| r.get(0))
        .map_err(db_error)?
        .collect::<Result<_, _>>()
        .map_err(db_error)?;
    for id in &ids {
        cancel_queued(connection, &target.run_id, id, now_ms)?;
    }
    Ok(ids.len() as i64)
}

/// An explicit stop discards unpromoted isolated worktrees at or below `target` so
/// the reaper removes them and frees their cohort slots.
fn discard_worktrees_below(
    connection: &Connection,
    target: &Agent,
    now_ms: i64,
) -> Result<i64, String> {
    let path = target.path.as_str();
    connection
        .execute(
            "UPDATE orchestration_workers
             SET result_commit_sha = NULL
             WHERE run_id = ?1
               AND (path = ?2 OR (path > ?2 || '/' AND path < ?2 || '0'))
               AND isolation = 'worktree'
               AND worktree_cleaned_at_ms IS NULL
               AND promoted_at_ms IS NULL",
            params![target.run_id, path],
        )
        .map_err(db_error)?;
    let retired = connection
        .execute(
            "UPDATE orchestration_workers
             SET state = 'stopped', status_state = 'stopped', updated_at_ms = ?3
             WHERE run_id = ?1
               AND (path = ?2 OR (path > ?2 || '/' AND path < ?2 || '0'))
               AND isolation = 'worktree'
               AND worktree_cleaned_at_ms IS NULL
               AND promoted_at_ms IS NULL
               AND state = 'completed'",
            params![target.run_id, path, now_ms],
        )
        .map_err(db_error)?;
    Ok(retired as i64)
}

fn interrupt(
    connection: &Connection,
    caller: &Agent,
    target: &Agent,
    now_ms: i64,
) -> Result<AgentStop, ServiceRefusal> {
    if !target.live {
        return Err(ServiceRefusal::new("recipient_closed"));
    }
    connection
        .execute(
            "UPDATE orchestration_workers
             SET turn_phase = 'idle', idle_reason = 'interrupted', updated_at_ms = ?3
             WHERE id = ?1 AND current_generation = ?2",
            params![target.worker_id, target.generation, now_ms],
        )
        .map_err(db_error)?;
    post(
        connection,
        &Notice {
            run_id: &caller.run_id,
            to_worker_id: &caller.worker_id,
            to_path: caller.path.as_str(),
            about_worker_id: &target.worker_id,
            event: SystemEvent::Interrupted,
            text: &format!("{} was interrupted.", target.path.as_str()),
            key: &format!("interrupted:{}:{now_ms}", target.worker_id),
            now_ms,
        },
    )?;
    Ok(AgentStop {
        state: StopState::Interrupted,
        operation_id: None,
        affected: 1,
        targets: Vec::new(),
    })
}
