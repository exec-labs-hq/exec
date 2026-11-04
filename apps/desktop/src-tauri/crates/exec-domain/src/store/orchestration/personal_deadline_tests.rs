//! Dependency waits do not consume a personal chat's bounded capacity wait.
use super::dispatch_snapshot::build;
use super::message_fixture::{swarm, Swarm, NOW};
use crate::orchestration::delegate::DispatchPolicy;
use crate::orchestration::delegation_policy::QUEUE_DEADLINE_MS;
use crate::orchestration::dispatcher::{next, Decision, FailCode};
use rusqlite::params;

fn fixture(personal: bool, dependencies: &str) -> Swarm {
    let fixture = swarm();
    let db = fixture.store.lock_connection().unwrap();
    if personal {
        db.execute_batch(
            "UPDATE threads SET repository_id=NULL,branch='',kind='task' WHERE id='thread-1';
            UPDATE conversations SET purpose='personal' WHERE id='conversation-1';
            UPDATE runs SET repository_id=NULL WHERE parent_conversation_id='conversation-1';",
        )
        .unwrap();
    }
    db.execute(
        "UPDATE orchestration_workers SET turn_phase='waiting' WHERE id=?1",
        [&fixture.a.id],
    )
    .unwrap();
    db.execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms,activity_state)
        VALUES(?1,1,0,'managed','codex','running',0,?2,'waiting_input')", params![fixture.a.id,NOW]).unwrap();
    let role = serde_json::json!({"v":1,"source":"builtin","roleId":"builtin_investigator","slug":"investigator","name":"Investigator","summary":"Inspect","instructions":"Inspect","mutation":"read_only","isolation":"shared","planner":false,"canDelegate":false,"candidates":[{"position":0,"mode":"managed","agent":"codex","model":null}]}).to_string();
    db.execute("INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms,parent_worker_id,parent_run_id,name,depends_on_json,role_snapshot_json)
        VALUES('dependent','user-1','thread-1','conversation-1','builtin_investigator','Inspect','Inspect',?1,?2,?3,'dependent',?4,?5)",params![NOW,fixture.root.id,fixture.run_id,dependencies,role]).unwrap();
    drop(db);
    fixture
}

fn decisions(fixture: &Swarm, now_ms: i64, slots: i64) -> Vec<Decision> {
    let db = fixture.store.lock_connection().unwrap();
    let policy = DispatchPolicy {
        rsi_swarm_enabled: true,
        machine_running_ceiling: slots,
        loaded_sessions: Some(Vec::new()),
    };
    let (snapshot, capacity) = build(&db, &fixture.run_id, &policy, now_ms).unwrap();
    next(&snapshot, &capacity)
}

fn complete(fixture: &Swarm, now_ms: i64) {
    let db = fixture.store.lock_connection().unwrap();
    db.execute("UPDATE orchestration_worker_attempts SET state='succeeded',ended_at_ms=?2 WHERE worker_id=?1",params![fixture.a.id,now_ms]).unwrap();
    db.execute(
        "UPDATE orchestration_workers SET state='completed',updated_at_ms=?2 WHERE id=?1",
        params![fixture.a.id, now_ms],
    )
    .unwrap();
}

#[test]
fn personal_deadline_long_question_wait_then_completion_starts_dependent() {
    let fixture = fixture(true, "[\"a\"]");
    let after_day = NOW + QUEUE_DEADLINE_MS + 60_000;
    assert!(
        decisions(&fixture, after_day, 4).is_empty(),
        "a pending prerequisite is not a dispatch candidate"
    );
    complete(&fixture, after_day);
    assert!(
        matches!(decisions(&fixture, after_day, 4).as_slice(), [Decision::Start { queue_id, .. }] if queue_id == "dependent")
    );
}

#[test]
fn personal_deadline_capacity_wait_still_expires_after_dependency_finishes() {
    let fixture = fixture(true, "[\"a\"]");
    let completed = NOW + QUEUE_DEADLINE_MS + 60_000;
    complete(&fixture, completed);
    assert!(decisions(&fixture, completed, 0).is_empty());
    assert!(matches!(
        decisions(&fixture, completed + QUEUE_DEADLINE_MS, 4).as_slice(),
        [Decision::Fail {
            code: FailCode::Expired,
            ..
        }]
    ));
}

#[test]
fn personal_deadline_without_dependencies_keeps_original_capacity_deadline() {
    let fixture = fixture(true, "[]");
    assert!(matches!(
        decisions(&fixture, NOW + QUEUE_DEADLINE_MS, 4).as_slice(),
        [Decision::Fail {
            code: FailCode::Expired,
            ..
        }]
    ));
}

#[test]
fn personal_deadline_project_dependency_wait_keeps_existing_expiry() {
    let fixture = fixture(false, "[\"a\"]");
    let completed = NOW + QUEUE_DEADLINE_MS + 60_000;
    complete(&fixture, completed);
    assert!(matches!(
        decisions(&fixture, completed, 4).as_slice(),
        [Decision::Fail {
            code: FailCode::Expired,
            ..
        }]
    ));
}
