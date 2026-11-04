//! The actual personal get/list composition explains native queued waits without writing.
use super::*;
use crate::orchestration::delegate_item::DelegateItem;
use crate::orchestration::service::{DelegateRequest, OrchestrationService};
use crate::orchestration::service_fixture::ports;
use crate::orchestration::types::SwarmIsolation;
use crate::store::ledger::NewConversationBinding;
use crate::store::orchestration::message_fixture::{swarm, NOW};
use crate::store::orchestration::ControlRunRequest;
use serde_json::Value;
use std::sync::Arc;

struct Fixture {
    store: Arc<Store>,
    tasks: TaskService,
    thread: String,
    run: String,
    first: String,
    queued: String,
    _root: tempfile::TempDir,
}
fn fixture(dependency: bool, read_only: bool) -> Fixture {
    let store = swarm().store;
    let root = tempfile::tempdir().unwrap();
    let tasks = TaskService::new(root.path().join("tasks")).unwrap();
    let thread = uuid::Uuid::new_v4().to_string();
    let chat = uuid::Uuid::new_v4().to_string();
    tasks
        .create_personal_conversation(
            &store,
            NewConversationBinding {
                id: &chat,
                thread_id: &thread,
                user_id: "user-1",
                title: "Personal",
                title_source: "generated",
                harness_id: "codex",
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: NOW / 1000,
            },
        )
        .unwrap();
    store
        .set_conversation_swarm_enabled("user-1", &chat, true)
        .unwrap();
    let run = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: &thread,
            conversation_id: &chat,
            objective: "Changes",
            now_ms: NOW,
        })
        .unwrap()
        .run_id;
    let item = |name: &str, role: &str| DelegateItem {
        name: Some(name.into()),
        role: Some(role.into()),
        spec: None,
        task: format!("Do {name}"),
        title: Some(format!("Change {name}")),
        agent: None,
        isolation: SwarmIsolation::Shared,
        base_commit_sha: None,
        depends_on: vec![],
        key: Some(name.into()),
    };
    let mut second = item("second", if read_only { "reviewer" } else { "implementer" });
    if dependency {
        second.depends_on = vec!["first".into()];
    }
    let service = OrchestrationService::new(store.clone(), ports(&store).0);
    let receipts = service
        .delegate(
            &chat,
            &DelegateRequest {
                items: vec![item("first", "implementer"), second],
                window: Some(if read_only { 1 } else { 2 }),
            },
            NOW,
        )
        .unwrap()
        .receipts;
    Fixture {
        store,
        tasks,
        thread,
        run,
        first: receipts[0].worker_id.clone(),
        queued: format!("queued_{}", receipts[1].worker_id),
        _root: root,
    }
}

fn queued(f: &Fixture, active: bool) -> Value {
    let run = if active {
        f.tasks
            .read_active_orchestrations(&f.store, "user-1", NOW + 1)
            .unwrap()
            .into_iter()
            .find(|r| r.run_id == f.run)
            .unwrap()
    } else {
        f.tasks
            .read_orchestration(&f.store, "user-1", &f.thread, NOW + 1)
            .unwrap()
            .unwrap()
    };
    let value = serde_json::to_value(run).unwrap();
    value["workers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["id"] == f.queued)
        .unwrap()
        .clone()
}

#[test]
fn personal_queued_writer_explains_native_holder_on_both_task_reads() {
    let f = fixture(false, false);
    for active in [false, true] {
        let value = queued(&f, active);
        assert_eq!(value["liveness"], "queued");
        assert_eq!(value["waitingOn"]["kind"], "writer_busy");
        assert_eq!(value["waitingOn"]["workerId"], f.first);
        assert_eq!(value["waitingOn"]["title"], "Change first");
    }
}

#[test]
fn personal_queued_dependency_precedes_writer_contention() {
    let f = fixture(true, false);
    for active in [false, true] {
        let value = queued(&f, active);
        assert_eq!(value["waitingOn"]["kind"], "dependency_pending");
        assert_eq!(value["waitingOn"]["workerId"], f.first);
    }
}

#[test]
fn personal_queue_capacity_read_only_and_unheld_or_expired_or_isolated_writer_have_no_wait_target()
{
    let read_only = fixture(false, true);
    assert!(queued(&read_only, true).get("waitingOn").is_none());
    for guard in ["no-lease", "expired-lease", "isolated"] {
        let f = fixture(false, false);
        let db = f.store.lock_connection().unwrap();
        match guard {
            "no-lease" => {
                db.execute(
                    "DELETE FROM worktree_write_leases WHERE worktree_key=?1",
                    [&f.thread],
                )
                .unwrap();
            }
            "expired-lease" => {
                db.execute("UPDATE worktree_write_leases SET lease_kind='parent',acquired_at_ms=?2,expires_at_ms=?3 WHERE worktree_key=?1",(&f.thread,NOW-100,NOW-1)).unwrap();
            }
            _ => {
                db.execute("UPDATE orchestration_queued_requests SET isolation='worktree' WHERE parent_run_id=?1",[&f.run]).unwrap();
            }
        }
        let before: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM worktree_write_leases WHERE worktree_key=?1",
                [&f.thread],
                |r| r.get(0),
            )
            .unwrap();
        drop(db);
        for active in [false, true] {
            assert!(queued(&f, active).get("waitingOn").is_none(), "{guard}");
        }
        let after: i64 = f
            .store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM worktree_write_leases WHERE worktree_key=?1",
                [&f.thread],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(before, after, "a read must never purge a lease: {guard}");
    }
}

#[test]
fn project_legacy_and_foreign_task_reads_never_get_personal_wait_metadata() {
    for project in [false, true] {
        let f = fixture(false, false);
        assert!(f
            .tasks
            .read_active_orchestrations(&f.store, "other-user", NOW)
            .unwrap()
            .is_empty());
        assert!(f
            .tasks
            .read_orchestration(&f.store, "other-user", &f.thread, NOW)
            .unwrap()
            .is_none());
        let db = f.store.lock_connection().unwrap();
        if project {
            db.execute("UPDATE threads SET kind='repository',repository_id='repo-1',branch='main' WHERE id=?1",[&f.thread]).unwrap();
            db.execute(
                "UPDATE runs SET repository_id='repo-1' WHERE id=?1",
                [&f.run],
            )
            .unwrap();
        } else {
            db.execute("UPDATE conversations SET purpose=NULL WHERE id=(SELECT parent_conversation_id FROM runs WHERE id=?1)",[&f.run]).unwrap();
        }
        drop(db);
        for active in [false, true] {
            assert!(queued(&f, active).get("waitingOn").is_none());
        }
    }
}
