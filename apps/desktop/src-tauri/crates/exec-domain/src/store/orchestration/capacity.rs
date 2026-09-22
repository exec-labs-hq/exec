//! What the scheduler would decide right now, reported to whoever asks.
//!
//! An orchestrator choosing between "delegate the reviewer too" and "wait for
//! the implementer to land" cannot make that call without knowing whether a
//! seat exists. Previously it had to fire a start and read the refusal, which
//! turns a planning question into a side effect.
//!
//! This is strictly advisory. It takes no locks and reserves nothing, so a
//! seat reported free here can be taken by the time a start arrives.
//! Admission stays the only authority; the numbers below exist so a caller
//! can make an informed guess, not so it can skip the gate.

use super::super::{db_error, Store};
use super::admission_support::{
    count_active_mutation_workers, count_active_workers, count_active_workers_in_run,
};
use super::types::{machine_active_workers_ceiling, AdmissionLimits};

/// A point-in-time view of delegation capacity for one run.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapacitySnapshot {
    /// Whether delegation is switched on at all.
    pub delegation_enabled: bool,
    pub active_workers_in_run: i64,
    pub max_active_workers_in_run: i64,
    pub active_mutation_workers_in_run: i64,
    pub max_active_mutation_workers_in_run: i64,
    /// Active workers for this person across every run on this machine.
    pub active_workers_on_machine: i64,
    pub max_active_workers_on_machine: i64,
    /// Requests already waiting on this run.
    pub queue_depth: i64,
    /// The worker currently holding the worktree write lease, if any. An
    /// orchestrator that wants to start a file-changing worker should expect
    /// to wait while this is set.
    pub write_lease_holder: Option<String>,
    /// Whether one more read-only worker could start right now.
    pub can_start_read_only: bool,
    /// Whether one more file-changing worker could start right now.
    pub can_start_mutating: bool,
}

impl Store {
    /// Capacity for one run, computed from the same counts admission uses.
    pub fn capacity_snapshot(
        &self,
        user_id: &str,
        thread_id: &str,
        limits: AdmissionLimits,
    ) -> Result<CapacitySnapshot, String> {
        let limits = limits.clamped();
        let guard = self.lock_connection()?;

        let active_workers_on_machine = count_active_workers(&guard, user_id)?;
        let active_workers_in_run = count_active_workers_in_run(&guard, user_id, thread_id)?;
        let active_mutation_workers_in_run =
            count_active_mutation_workers(&guard, user_id, thread_id)?;
        let queue_depth: i64 = guard
            .query_row(
                "SELECT COUNT(*) FROM orchestration_queued_requests
                 WHERE user_id = ?1 AND thread_id = ?2",
                rusqlite::params![user_id, thread_id],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        let write_lease_holder: Option<String> = guard
            .query_row(
                "SELECT holder_worker_id FROM worktree_write_leases WHERE thread_id = ?1",
                rusqlite::params![thread_id],
                |row| row.get(0),
            )
            .map_err(db_error)
            .ok();

        let machine_ceiling = machine_active_workers_ceiling();
        let room_on_machine = active_workers_on_machine < machine_ceiling;
        let room_in_run = active_workers_in_run < limits.max_active_workers;
        let can_start_read_only = limits.delegation_enabled && room_on_machine && room_in_run;
        let can_start_mutating = can_start_read_only
            && active_mutation_workers_in_run < limits.max_active_mutation_workers
            && write_lease_holder.is_none();

        Ok(CapacitySnapshot {
            delegation_enabled: limits.delegation_enabled,
            active_workers_in_run,
            max_active_workers_in_run: limits.max_active_workers,
            active_mutation_workers_in_run,
            max_active_mutation_workers_in_run: limits.max_active_mutation_workers,
            active_workers_on_machine,
            max_active_workers_on_machine: machine_ceiling,
            queue_depth,
            write_lease_holder,
            can_start_read_only,
            can_start_mutating,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_700_000_000_000;

    fn limits(workers: i64, mutating: i64, enabled: bool) -> AdmissionLimits {
        AdmissionLimits {
            max_active_workers: workers,
            max_active_mutation_workers: mutating,
            delegation_enabled: enabled,
        }
    }

    fn fixture() -> Store {
        let store = Store::open_in_memory().unwrap();
        store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','E','local','/tmp/x','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-1','thread-1','user-1','T','codex','generated',1,1);",
            )
            .unwrap();
        store
    }

    #[test]
    fn an_idle_run_can_start_both_kinds() {
        let store = fixture();
        let snapshot = store
            .capacity_snapshot("user-1", "thread-1", limits(4, 1, true))
            .unwrap();
        assert_eq!(snapshot.active_workers_in_run, 0);
        assert_eq!(snapshot.queue_depth, 0);
        assert!(snapshot.can_start_read_only);
        assert!(snapshot.can_start_mutating);
        assert!(snapshot.write_lease_holder.is_none());
    }

    #[test]
    fn disabling_delegation_closes_both_doors() {
        let store = fixture();
        let snapshot = store
            .capacity_snapshot("user-1", "thread-1", limits(4, 1, false))
            .unwrap();
        assert!(!snapshot.delegation_enabled);
        assert!(!snapshot.can_start_read_only);
        assert!(!snapshot.can_start_mutating);
    }

    #[test]
    fn queue_depth_reflects_waiting_requests() {
        let store = fixture();
        for key in ["a", "b", "c"] {
            store
                .queue_enqueue(&super::super::queue::QueueEnqueue {
                    user_id: "user-1",
                    thread_id: "thread-1",
                    parent_conversation_id: "parent-1",
                    role_id: "builtin_reviewer",
                    task: "Inspect.",
                    title: "Inspect",
                    requested_agent_id: None,
                    idempotency_key: Some(key),
                    exec_task_id: None,
                    delegation_receipt_id: None,
                    parent_worker_id: None,
                    tree_role: None,
                    now_ms: NOW,
                })
                .unwrap();
        }
        let snapshot = store
            .capacity_snapshot("user-1", "thread-1", limits(4, 1, true))
            .unwrap();
        // A deep queue does not block new starts: capacity, not backlog, is
        // what admission gates on.
        assert_eq!(snapshot.queue_depth, 3);
        assert!(snapshot.can_start_read_only);
    }

    #[test]
    fn the_reported_limits_are_the_clamped_ones() {
        let store = fixture();
        // A nonsense configuration must be reported as what the scheduler
        // will actually apply, never as what was requested.
        let snapshot = store
            .capacity_snapshot("user-1", "thread-1", limits(i64::MAX, 99, true))
            .unwrap();
        assert_eq!(
            snapshot.max_active_workers_in_run,
            super::super::types::MAX_ACTIVE_WORKERS_CEILING
        );
        assert_eq!(
            snapshot.max_active_mutation_workers_in_run,
            super::super::types::MAX_ACTIVE_MUTATION_WORKERS_CEILING
        );
    }
}
