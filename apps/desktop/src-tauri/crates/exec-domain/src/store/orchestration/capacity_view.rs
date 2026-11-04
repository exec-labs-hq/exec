//! What an agent may expect right now if it delegates: advice, never a reservation.

use rusqlite::params;

use super::delegate_guards::budget_left;
use super::delegate_prepare::delegating_caller;
use super::dispatch_snapshot::{active_children, machine_load, rsi_worktrees, windows};
use super::lease::holder;
use super::session_budget::host_session_room;
use crate::orchestration::delegate::DispatchPolicy;
use crate::orchestration::delegation_policy::{
    MAX_DELEGATION_DEPTH, MAX_RSI_WORKTREES_PER_COHORT, PARENT_WINDOW_DEFAULT,
};
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::orchestration::MutationCapability;
use crate::store::{db_error, Store};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapacityView {
    pub can_start_read_only: bool,
    pub can_start_mutating: bool,
    /// Whether a Host-attached (managed) worker could start now. A terminal worker
    /// needs no Host session, so `can_start_*` keeps its meaning and this narrows it.
    pub can_start_managed: bool,
    pub active_in_run: i64,
    pub queue_depth: i64,
    pub write_lease_holder: Option<String>,
    pub depth_remaining: i64,
    pub worktree_depth_remaining: i64,
    pub window_free: i64,
    pub window_size: i64,
    pub run_budget_left: i64,
    pub can_spawn_worktree: bool,
    pub active_rsi_worktrees: i64,
    /// Whether the caller itself may write, which bounds what it may delegate.
    pub caller_may_mutate: bool,
    pub caller_depth: i64,
}

impl Store {
    /// The room the caller has to delegate. Takes no lock beyond the read and reserves nothing.
    pub fn orchestration_capacity(
        &self,
        conversation_id: &str,
        policy: &DispatchPolicy,
        now_ms: i64,
    ) -> Result<CapacityView, ServiceRefusal> {
        let connection = self.lock_connection()?;
        let caller = delegating_caller(&connection, conversation_id)?;
        let (user_id, mutation): (String, String) = connection
            .query_row(
                "SELECT run.user_id, worker.mutation_capability
                 FROM orchestration_workers AS worker JOIN runs AS run ON run.id = worker.run_id
                 WHERE worker.id = ?1",
                params![caller.worker_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(db_error)?;
        let may_mutate =
            caller.path.is_root() || MutationCapability::parse(&mutation).is_mutating();
        let (running, _) = machine_load(&connection, &user_id)?;
        let path = caller.path.as_str().to_string();
        let window_size = windows(&connection, &caller.run_id)?
            .get(&path)
            .copied()
            .unwrap_or(PARENT_WINDOW_DEFAULT);
        let active = i64::from(
            active_children(&connection, &caller.run_id)?
                .get(&path)
                .copied()
                .unwrap_or(0),
        );
        let window_free = (i64::from(window_size) - active).max(0);
        let spots = policy.machine_running_ceiling - running > 0;
        let lease = holder(&connection, &caller.worktree_key, now_ms)?;
        let pen_free = lease
            .as_ref()
            .is_none_or(|h| h.worker_id == caller.worker_id);
        let rsi = rsi_worktrees(&connection, &caller.run_id)?
            .get(&path)
            .map_or(0, |paths| paths.len() as i64);
        let queue_depth: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM orchestration_queued_requests WHERE parent_run_id = ?1",
                params![caller.run_id],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        let active_in_run: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM orchestration_workers AS worker
                 JOIN orchestration_worker_attempts AS attempt
                   ON attempt.worker_id = worker.id AND attempt.generation = worker.current_generation
                 WHERE worker.run_id = ?1 AND worker.parent_worker_id IS NOT NULL
                   AND attempt.state IN ('admitting', 'running')
                   AND worker.turn_phase IN ('running', 'settling')",
                params![caller.run_id],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        let can_read = spots && window_free > 0;
        let host_room =
            host_session_room(&connection, &user_id, policy.loaded_sessions.as_deref())?;
        Ok(CapacityView {
            can_start_read_only: can_read,
            can_start_mutating: can_read && pen_free && may_mutate,
            can_start_managed: can_read && host_room > 0,
            active_in_run,
            queue_depth,
            write_lease_holder: lease.map(|h| h.path),
            depth_remaining: (MAX_DELEGATION_DEPTH - caller.path.depth()).max(0),
            worktree_depth_remaining: i64::from(caller.path.is_root()),
            window_free,
            window_size: i64::from(window_size),
            run_budget_left: budget_left(&connection, &caller.run_id)?.max(0),
            can_spawn_worktree: policy.rsi_swarm_enabled
                && caller.path.is_root()
                && may_mutate
                && rsi < MAX_RSI_WORKTREES_PER_COHORT,
            active_rsi_worktrees: rsi,
            caller_may_mutate: may_mutate,
            caller_depth: caller.path.depth(),
        })
    }
}
