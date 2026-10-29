use super::executor_harness::HarnessManagedExecutor;
use super::executor_managed::ManagedExecutor;
use super::tests::setup;
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::tasks::TaskService;
use std::sync::Arc;

#[test]
fn missing_owner_is_not_proof_of_native_stop() {
    let h = setup();
    let temp = tempfile::tempdir().unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let harness = Arc::new(HarnessHostRuntime::new(
        h.store.clone(),
        temp.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let tasks = Arc::new(TaskService::new(temp.path().join("tasks")).unwrap());
    let executor =
        HarnessManagedExecutor::new(h.store.clone(), harness, tasks, runtime.handle().clone());
    assert!(executor
        .stop_session("missing-conversation", false)
        .is_err());
    assert!(!executor.is_quiescent("missing-conversation").unwrap());
}

#[test]
fn tombstoned_conversation_requires_owned_durable_stop() {
    let h = setup();
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET deleted_at=1 WHERE id=?1",
            [&h.root_conv],
        )
        .unwrap();
    let temp = tempfile::tempdir().unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let harness = Arc::new(HarnessHostRuntime::new(
        h.store.clone(),
        temp.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let tasks = Arc::new(TaskService::new(temp.path().join("tasks")).unwrap());
    let executor =
        HarnessManagedExecutor::new(h.store.clone(), harness, tasks, runtime.handle().clone());
    assert!(executor.stop_session(&h.root_conv, false).is_err());
    let root: String = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT id FROM orchestration_workers WHERE run_id=?1 AND parent_worker_id IS NULL",
            [&h.run_id],
            |row| row.get(0),
        )
        .unwrap();
    let preview = h.store.stop_preview("user-1", &root).unwrap();
    h.store
        .begin_stop_operation(
            "user-1",
            &root,
            &preview.tree_version,
            super::tests::NOW + 1,
        )
        .unwrap();
    assert!(executor.stop_session(&h.root_conv, false).is_ok());
}
