//! Native archive driver proves teardown, durable retry and no later launch.
use super::super::tests::{item, setup, Harness, NOW};
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::orchestration::service::DelegateRequest;
use std::sync::Arc;

fn personal(harness: &Harness) {
    harness.store.lock_connection().unwrap().execute_batch("UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1';
        UPDATE conversations SET purpose='personal' WHERE id='conv-root';
        UPDATE runs SET repository_id=NULL WHERE parent_conversation_id='conv-root';
        INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
        VALUES('other-task',NULL,'user-1','Other task',1,1,1,'','/tmp/other-task','task');
        INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
        VALUES('other-chat','other-task','user-1','Other task','codex',1,1);").unwrap();
}

fn runtime(harness: &Harness, path: &std::path::Path) -> Arc<HarnessHostRuntime> {
    Arc::new(HarnessHostRuntime::new(
        harness.store.clone(),
        path.join("artifacts"),
        None,
        "test".into(),
    ))
}

#[test]
fn personal_archive_native_driver_stops_preparing_running_and_queued_without_later_launch() {
    let h = setup();
    personal(&h);
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("running", "Inspect")],
                window: None,
            },
            NOW,
        )
        .unwrap();
    h.engine.tick(NOW + 1).unwrap();
    let mut dependent = item("later", "Use findings");
    dependent.depends_on = vec!["running".into()];
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("preparing", "Inspect independently"), dependent],
                window: None,
            },
            NOW + 2,
        )
        .unwrap();
    let created = h.managed.created.lock().unwrap().len();
    let temporary = tempfile::tempdir().unwrap();
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let lease = h
        .engine
        .close_task_for_archive(
            runtime(&h, temporary.path()),
            rt.handle(),
            "user-1",
            "thread-1",
            &h.root_conv,
        )
        .unwrap();
    assert!(h
        .store
        .personal_task_archive_ready("user-1", &h.root_conv)
        .unwrap());
    h.store
        .archive_task_conversation("user-1", &h.root_conv, (NOW + 3) / 1000)
        .unwrap();
    drop(lease);
    h.engine.tick(NOW + 4).unwrap();
    assert_eq!(
        h.managed.created.lock().unwrap().len(),
        created,
        "archival cannot launch a preparing or queued worker"
    );
    assert!(h.store.pending_stop_operations().unwrap().is_empty());
    let other: (Option<i64>, String) = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT archived_at,state FROM conversations WHERE id='other-chat'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert!(other.0.is_none());
    assert_ne!(other.1, "closed");
    h.store
        .restore_archived_task("user-1", &h.root_conv)
        .unwrap();
    h.engine.tick(NOW + 5).unwrap();
    assert_eq!(
        h.managed.created.lock().unwrap().len(),
        created,
        "restore reveals history without replaying work"
    );
    let root = h
        .store
        .ensure_control_run(exec_domain::store::orchestration::ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: &h.root_conv,
            objective: "New person-requested work",
            now_ms: NOW + 6,
        })
        .unwrap();
    assert_eq!(root.run_id, h.run_id);
    let mut fresh = item("fresh", "New person-requested work");
    fresh.key = Some("after-explicit-restore".into());
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![fresh],
                window: None,
            },
            NOW + 7,
        )
        .unwrap();
    h.engine.tick(NOW + 8).unwrap();
    assert_eq!(h.managed.created.lock().unwrap().len(), created + 1);
}

#[test]
fn personal_archive_native_driver_retains_pending_stop_until_quiescence_then_retries() {
    let h = setup();
    personal(&h);
    h.service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![item("running", "Inspect")],
                window: None,
            },
            NOW,
        )
        .unwrap();
    h.engine.tick(NOW + 1).unwrap();
    let child = h.managed.created.lock().unwrap()[0].conversation_id.clone();
    h.managed
        .not_quiescent
        .lock()
        .unwrap()
        .insert(child.clone());
    let temporary = tempfile::tempdir().unwrap();
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let host = runtime(&h, temporary.path());
    let result = h.engine.close_task_for_archive(
        host.clone(),
        rt.handle(),
        "user-1",
        "thread-1",
        &h.root_conv,
    );
    assert!(result.is_err());
    assert!(!h
        .store
        .personal_task_archive_ready("user-1", &h.root_conv)
        .unwrap());
    assert!(!h.store.pending_stop_operations().unwrap().is_empty());
    assert!(h
        .store
        .archived_task_scope("user-1", &h.root_conv)
        .unwrap()
        .is_none());
    h.managed.not_quiescent.lock().unwrap().remove(&child);
    let lease = h
        .engine
        .close_task_for_archive(host, rt.handle(), "user-1", "thread-1", &h.root_conv)
        .unwrap();
    h.store
        .archive_task_conversation("user-1", &h.root_conv, (NOW + 3) / 1000)
        .unwrap();
    drop(lease);
    assert!(h.store.pending_stop_operations().unwrap().is_empty());
}
