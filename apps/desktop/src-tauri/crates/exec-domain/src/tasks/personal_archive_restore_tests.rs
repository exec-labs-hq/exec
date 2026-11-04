//! Restore permits new personal work without replaying cancelled admissions.
use super::personal_archive_tests::fixture;
use crate::store::orchestration::message_fixture::{Swarm, NOW};
use crate::store::orchestration::ControlRunRequest;

fn archived() -> Swarm {
    let fixture = fixture();
    fixture
        .store
        .prepare_personal_task_archive("user-1", "conversation-1", NOW)
        .unwrap();
    let operation = fixture.store.pending_stop_operations().unwrap().remove(0);
    for target in operation.targets {
        fixture
            .store
            .settle_confirmed_worker_stop(&target.worker_id, target.generation, NOW + 1)
            .unwrap();
    }
    fixture
        .store
        .complete_stop_operation(&operation.operation_id, NOW + 2)
        .unwrap();
    fixture
        .store
        .archive_task_conversation("user-1", "conversation-1", 2)
        .unwrap();
    fixture
}
fn request() -> ControlRunRequest<'static> {
    ControlRunRequest {
        user_id: "user-1",
        thread_id: "thread-1",
        conversation_id: "conversation-1",
        objective: "New work",
        now_ms: NOW + 3,
    }
}

#[test]
fn personal_archive_restore_reopens_only_run_admission_and_waits_for_explicit_resume() {
    let fixture = archived();
    fixture
        .store
        .restore_archived_task("user-1", "conversation-1")
        .unwrap();
    let db = fixture.store.lock_connection().unwrap();
    let live:i64=db.query_row("SELECT COUNT(*) FROM orchestration_worker_attempts WHERE state IN ('admitting','running')",[],|r|r.get(0)).unwrap();
    assert_eq!(live, 0);
    let queued: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM orchestration_queued_requests",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(queued, 0);
    let paused: bool = db
        .query_row(
            "SELECT paused_at_ms IS NOT NULL FROM orchestration_parent_wakes WHERE run_id=?1",
            [&fixture.run_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(paused);
    drop(db);
    let root = fixture.store.ensure_control_run(request()).unwrap();
    assert_eq!(root.run_id, fixture.run_id);
    assert_eq!(root.worker_id, fixture.root.id);
    assert_eq!(root.generation, 2);
    let stopped:i64=fixture.store.lock_connection().unwrap().query_row("SELECT COUNT(*) FROM orchestration_workers WHERE id IN ('worker-a','worker-b','queued-personal') AND state='stopped'",[],|r|r.get(0)).unwrap();
    assert_eq!(stopped, 3);
}

#[test]
fn personal_archive_restore_never_rotates_a_settled_personal_run() {
    let fixture = archived();
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='settled',outcome='stopped',ended_at_ms=?2 WHERE id=?1",
            rusqlite::params![fixture.run_id, NOW + 2],
        )
        .unwrap();
    fixture
        .store
        .restore_archived_task("user-1", "conversation-1")
        .unwrap();
    assert!(fixture.store.ensure_control_run(request()).is_err());
    let count: i64 = fixture
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM runs WHERE parent_conversation_id='conversation-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}
