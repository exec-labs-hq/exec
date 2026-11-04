//! An interrupted archive keeps its accepted stop across a real database reopen.
use super::personal_archive_tests::fixture;
use crate::store::orchestration::message_fixture::NOW;
use crate::store::Store;

#[test]
fn personal_archive_pending_intent_survives_reopen_and_restart_never_retries_stopping_workers() {
    let fixture = fixture();
    fixture
        .store
        .prepare_personal_task_archive("user-1", "conversation-1", NOW)
        .unwrap();
    let operation = fixture.store.pending_stop_operations().unwrap().remove(0);
    let temporary = tempfile::tempdir().unwrap();
    let path = temporary.path().join("interrupted-archive.sqlite");
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    let reopened = Store::open(&path).unwrap();
    assert_eq!(
        reopened.pending_stop_operations().unwrap()[0].operation_id,
        operation.operation_id
    );
    let reconciled = reopened.orchestration_reconcile(NOW + 1).unwrap();
    assert!(reconciled.retried.is_empty());
    reopened
        .reconcile_orchestration_on_startup(NOW + 2)
        .unwrap();
    assert!(reopened
        .complete_stop_operation(&operation.operation_id, NOW + 3)
        .unwrap());
    assert!(reopened
        .personal_task_archive_ready("user-1", "conversation-1")
        .unwrap());
    assert!(reopened
        .archived_task_scope("user-1", "conversation-1")
        .unwrap()
        .is_none());
    reopened
        .archive_task_conversation("user-1", "conversation-1", 2)
        .unwrap();
}
