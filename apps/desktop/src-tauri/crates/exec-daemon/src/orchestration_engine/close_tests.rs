//! Stop obligations retain authority until physical teardown is confirmed.
use std::sync::Arc;

use super::e2e_fixture::{now, E2e};
use super::executor_managed::{
    InjectMessageRequest, InjectOutcome, ManagedExecutor, ManagedLaunchRequest,
};
use super::executor_select::{ExecutorError, SwarmExecutors};
use super::tests::FakeManaged;
use super::OrchestrationEngine;
use exec_domain::store::Store;
use serde_json::json;

struct StopFailure {
    inner: Arc<FakeManaged>,
    blocked: String,
    fail_stop: bool,
}
impl ManagedExecutor for StopFailure {
    fn create_session(
        &self,
        req: &ManagedLaunchRequest,
        now: i64,
    ) -> Result<String, ExecutorError> {
        self.inner.create_session(req, now)
    }
    fn deliver_prompt(&self, cid: &str, text: &str, now: i64) -> Result<(), ExecutorError> {
        self.inner.deliver_prompt(cid, text, now)
    }
    fn inject_message(
        &self,
        req: &InjectMessageRequest,
        now: i64,
    ) -> Result<InjectOutcome, ExecutorError> {
        self.inner.inject_message(req, now)
    }
    fn is_quiescent(&self, cid: &str) -> Result<bool, ExecutorError> {
        Ok(cid != self.blocked)
    }
    fn stop_session(&self, cid: &str, graceful: bool) -> Result<(), ExecutorError> {
        if cid == self.blocked && self.fail_stop {
            return Err(ExecutorError::provider_outage("stop_failed", "stop failed"));
        }
        self.inner.stop_session(cid, graceful)
    }
}

fn count(store: &Store, sql: &str) -> i64 {
    store
        .lock_connection()
        .unwrap()
        .query_row(sql, [], |r| r.get(0))
        .unwrap()
}

fn stop_two(fail_stop: bool) {
    let e = E2e::new();
    let mut root = e.root();
    let reply = root.call(
        "orchestration_delegate",
        json!({"items": [
            {"name":"blocked", "role":"implementer", "task":"edit", "isolation":"worktree"},
            {"name":"other", "role":"implementer", "task":"edit", "isolation":"worktree"}
        ]}),
    );
    assert_eq!(reply["totals"]["accepted"], 2);
    e.tick();
    let child = std::path::PathBuf::from(e.worker_column("/root/blocked", "w.child_worktree_path"));
    let root_id = e.worker_column("/root", "w.id");
    let preview = e.store.stop_preview("user-1", &root_id).unwrap();
    e.store
        .begin_stop_operation("user-1", &root_id, &preview.tree_version, now())
        .unwrap();
    let managed = Arc::new(StopFailure {
        inner: e.managed.clone(),
        blocked: e.conversation_of("/root/blocked"),
        fail_stop,
    });
    let engine = OrchestrationEngine::new(
        e.store.clone(),
        e.engine.service().clone(),
        SwarmExecutors::new(managed, e.terminal.clone()),
        None,
    );
    engine.tick(now() + 1).unwrap();
    assert_eq!(e.worker_column("/root/blocked", "(SELECT state FROM orchestration_worker_attempts WHERE worker_id=w.id AND generation=w.current_generation)"), "running");
    assert_eq!(
        count(&e.store, "SELECT COUNT(*) FROM worktree_write_leases"),
        1
    );
    assert!(child.is_dir(), "a still-live writer keeps its worktree");
    assert_eq!(e.store.pending_stop_operations().unwrap().len(), 1);
    assert_eq!(
        e.worker_column("/root/other", "w.state"),
        "stopped",
        "other targets can finish independently"
    );

    // A later successful sweep must discharge the same durable obligation.
    e.engine.tick(now() + 2).unwrap();
    assert!(e.store.pending_stop_operations().unwrap().is_empty());
    assert_eq!(
        count(&e.store, "SELECT COUNT(*) FROM worktree_write_leases"),
        0
    );
    assert!(!child.exists());
}

#[test]
fn failed_teardown_keeps_operation_lease_and_isolated_worktree() {
    stop_two(true);
}

#[test]
fn successful_stop_without_quiescence_keeps_operation_lease_and_worktree() {
    stop_two(false);
}

#[test]
fn timed_out_quiescence_never_reaps_a_leased_isolated_worktree() {
    let e = E2e::new();
    let mut root = e.root();
    root.call(
        "orchestration_delegate",
        json!({"items":[
            {"name":"writer", "role":"implementer", "task":"edit", "isolation":"worktree"}
        ]}),
    );
    e.tick();
    let cid = e.conversation_of("/root/writer");
    let child = std::path::PathBuf::from(e.worker_column("/root/writer", "w.child_worktree_path"));
    e.managed.not_quiescent.lock().unwrap().insert(cid);
    e.worker("/root/writer").call(
        "orchestration_send",
        json!({"to":"parent", "kind":"result", "outcome":"ok", "text":"done", "key":"done"}),
    );
    e.engine
        .tick(now() + super::settle::QUIESCENCE_TIMEOUT_MS + 1)
        .unwrap();
    assert_eq!(e.worker_column("/root/writer", "w.state"), "failed");
    assert_eq!(
        count(&e.store, "SELECT COUNT(*) FROM worktree_write_leases"),
        1
    );
    assert!(child.is_dir());
    assert!(e
        .store
        .orchestration_runs_with_worktrees()
        .unwrap()
        .contains(&e.run_id));
}
