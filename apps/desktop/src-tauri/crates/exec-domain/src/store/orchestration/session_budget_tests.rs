//! The Host session bound counts loaded and reserved sessions once, and queues the excess.
use super::dispatch_snapshot::build;
use super::message_fixture::{swarm, Swarm, NOW};
use super::session_budget::host_session_room;
use crate::orchestration::delegate::DispatchPolicy;
use crate::orchestration::dispatcher::{next, Decision};
use rusqlite::params;

fn fixture(modes: &[&str]) -> Swarm {
    let mode = modes[0];
    let fixture = swarm();
    let db = fixture.store.lock_connection().unwrap();
    db.execute(
        "UPDATE orchestration_workers SET turn_phase='waiting' WHERE id=?1",
        [&fixture.a.id],
    )
    .unwrap();
    db.execute(
        "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms,activity_state)
         VALUES(?1,1,0,?2,'codex','running',0,?3,'waiting_input')",
        params![fixture.a.id, mode, NOW],
    )
    .unwrap();
    let role = serde_json::json!({"v":1,"source":"builtin","roleId":"builtin_investigator","slug":"investigator","name":"Investigator","summary":"Inspect","instructions":"Inspect","mutation":"read_only","isolation":"shared","planner":false,"canDelegate":false,"candidates":modes.iter().enumerate().map(|(i,m)| serde_json::json!({"position":i,"mode":m,"agent":"codex","model":null})).collect::<Vec<_>>()}).to_string();
    db.execute(
        "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms,parent_worker_id,parent_run_id,name,depends_on_json,role_snapshot_json)
         VALUES('next','user-1','thread-1','conversation-1','builtin_investigator','Inspect','Inspect',?1,?2,?3,'next','[]',?4)",
        params![NOW, fixture.root.id, fixture.run_id, role],
    )
    .unwrap();
    drop(db);
    fixture
}

fn others(count: usize) -> Vec<String> {
    (0..count).map(|n| format!("chat-{n}")).collect()
}

fn started(fixture: &Swarm, loaded: Option<Vec<String>>) -> bool {
    let db = fixture.store.lock_connection().unwrap();
    let policy = DispatchPolicy {
        rsi_swarm_enabled: true,
        machine_running_ceiling: 44,
        loaded_sessions: loaded,
    };
    let (snapshot, capacity) = build(&db, &fixture.run_id, &policy, NOW).unwrap();
    matches!(
        next(&snapshot, &capacity).as_slice(),
        [Decision::Start { .. }]
    )
}

#[test]
fn a_full_host_queues_managed_work_even_when_every_session_is_idle() {
    let fixture = fixture(&["managed"]);
    // 31 idle chats plus the reserved worker whose session is not loaded yet: 32 in all.
    assert!(!started(&fixture, Some(others(31))));
    assert!(started(&fixture, Some(others(30))));
}

#[test]
fn a_loaded_worker_session_is_counted_once() {
    let fixture = fixture(&["managed"]);
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               SELECT 'worker-chat',thread_id,user_id,title,harness_id,title_source,created_at,updated_at
               FROM conversations WHERE id='conversation-1';
             UPDATE orchestration_worker_attempts SET child_conversation_id='worker-chat';",
        )
        .unwrap();
    let mut loaded = others(30);
    loaded.push("worker-chat".into());
    let db = fixture.store.lock_connection().unwrap();
    assert_eq!(host_session_room(&db, "user-1", Some(&loaded)).unwrap(), 1);
}

#[test]
fn a_parked_worker_that_was_detached_does_not_reserve_an_unused_session() {
    let fixture = fixture(&["managed"]);
    fixture.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at,state,native_session_id)
           SELECT 'parked-chat',thread_id,user_id,title,harness_id,title_source,created_at,updated_at,'idle','saved-native'
           FROM conversations WHERE id='conversation-1';
         UPDATE orchestration_worker_attempts SET child_conversation_id='parked-chat';",
    ).unwrap();
    assert!(
        started(&fixture, Some(others(31))),
        "a detached parked worker holds no physical slot"
    );
    let mut attached = others(31);
    attached.push("parked-chat".into());
    assert!(
        !started(&fixture, Some(attached)),
        "the same parked worker counts while attached"
    );
}

#[test]
fn terminal_work_is_never_held_by_the_host_session_bound() {
    let fixture = fixture(&["terminal"]);
    assert!(started(&fixture, Some(others(32))));
}

#[test]
fn the_preferred_candidate_decides_so_terminal_first_work_still_starts() {
    let fixture = fixture(&["terminal", "managed"]);
    assert!(started(&fixture, Some(others(32))));
    let fixture = self::fixture(&["managed", "terminal"]);
    assert!(!started(&fixture, Some(others(32))));
}

#[test]
fn an_unknown_host_queues_managed_work_for_a_tick_instead_of_assuming_it_empty() {
    let fixture = fixture(&["managed"]);
    assert!(!started(&fixture, None));
    assert!(started(&fixture, Some(Vec::new())));
}

#[test]
fn the_rust_cap_matches_the_core_cap() {
    let source =
        include_str!("../../../../../../../../packages/core/src/harness-host/outboundArbiter.ts");
    assert!(
        source.contains(&format!(
            "MAX_ACTIVE_HARNESS_SESSIONS = {}",
            super::session_budget::HOST_SESSION_CAP
        )),
        "HOST_SESSION_CAP must mirror MAX_ACTIVE_HARNESS_SESSIONS"
    );
}
