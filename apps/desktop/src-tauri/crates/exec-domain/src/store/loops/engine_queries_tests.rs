//! The questions the Loop engine asks the Store every second.

use super::pause_fixtures::{fixture, text, NOW};
use crate::store::Store;

const ENGINE: &str = "engine-1";

fn claimed(store: &Store) -> super::ClaimedRunJob {
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE run_jobs SET not_before_ms=0", [])
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='queued',parent_conversation_id=NULL,thread_id=NULL",
            [],
        )
        .unwrap();
    store.claim_run_job("user-1", ENGINE, NOW).unwrap().unwrap()
}

#[test]
fn the_engine_lists_only_its_own_claimed_jobs() {
    let store = fixture(Some("enabled"), None);
    assert!(store.claimed_run_jobs(ENGINE, 10).unwrap().is_empty());
    let job = claimed(&store);
    let listed = store.claimed_run_jobs(ENGINE, 10).unwrap();
    assert_eq!(
        (listed.len(), listed[0].run.id.as_str(), listed[0].fence),
        (1, "run-1", job.fence)
    );
    assert!(store
        .claimed_run_jobs("another-engine", 10)
        .unwrap()
        .is_empty());
}

#[test]
fn deferring_a_claim_requeues_it_for_later_and_can_start_the_next_attempt() {
    let store = fixture(Some("enabled"), None);
    let job = claimed(&store);
    assert!(store
        .defer_run_job(&job, 15_000, true, "Could not reach the Git host.", NOW)
        .unwrap());
    let connection = store.lock_connection().unwrap();
    assert_eq!(
        text(&connection, "SELECT job.state||'|'||job.not_before_ms||'|'||run.phase||'|'||run.start_attempt FROM run_jobs AS job JOIN runs AS run ON run.id=job.run_id"),
        format!("queued|{}|queued|2", NOW + 15_000)
    );
    assert_eq!(
        text(&connection, "SELECT kind FROM loop_run_events"),
        "retry"
    );
    drop(connection);
    assert!(
        !store.defer_run_job(&job, 1, false, "stale", NOW).unwrap(),
        "a stale fence cannot defer"
    );
}

#[test]
fn live_pursuits_past_their_deadline_are_found_with_their_session() {
    let store = fixture(Some("enabled"), None);
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET pursuit_deadline_at_ms=?1", [NOW - 1])
        .unwrap();
    let overdue = store.overdue_pursuit_runs(NOW, 10).unwrap();
    assert_eq!(overdue.len(), 1);
    assert_eq!(
        (
            overdue[0].run_id.as_str(),
            overdue[0].conversation_id.as_deref()
        ),
        ("run-1", Some("conv-1"))
    );
    assert!(
        store.overdue_pursuit_runs(NOW - 2, 10).unwrap().is_empty(),
        "not yet"
    );
    store
        .pause_pursuit(
            "user-1",
            "run-1",
            crate::loops::failure::PauseCode::TimeLimit,
            &Default::default(),
            None,
            NOW,
        )
        .unwrap();
    assert!(
        store.overdue_pursuit_runs(NOW, 10).unwrap().is_empty(),
        "a settled Run is not overdue"
    );
}

#[test]
fn a_settled_run_whose_session_is_still_open_needs_closing_once() {
    let store = fixture(Some("enabled"), None);
    {
        let connection = store.lock_connection().unwrap();
        connection
            .execute_batch(&format!(
                "INSERT INTO agent_start_requests(idempotency_key,user_id,repository_id,spec_json,spec_sha256,thread_id,
                   conversation_id,state,lease_epoch,deadline_at_ms,tags,created_at_ms,updated_at_ms)
                 VALUES('loop-run:run-1:1','user-1','repo-1','{{}}','{}','thread-1','conv-1','prompted',1,{},'[]',1,1);",
                "a".repeat(64),
                NOW + 1000
            ))
            .unwrap();
    }
    assert!(
        store.settled_runs_unclosed(10).unwrap().is_empty(),
        "a live Run keeps its session"
    );
    store
        .pause_pursuit(
            "user-1",
            "run-1",
            crate::loops::failure::PauseCode::TimeLimit,
            &Default::default(),
            None,
            NOW,
        )
        .unwrap();
    let unclosed = store.settled_runs_unclosed(10).unwrap();
    assert_eq!(
        (unclosed.len(), unclosed[0].conversation_id.as_str()),
        (1, "conv-1")
    );
    store
        .request_stop(
            "user-1",
            crate::store::sessions::StopTarget::Conversation("conv-1"),
            NOW,
        )
        .unwrap();
    assert!(
        store.settled_runs_unclosed(10).unwrap().is_empty(),
        "once stop is requested the stop lane owns it"
    );
}

#[test]
fn bound_runs_are_the_ones_a_restart_interrupts() {
    let store = fixture(Some("enabled"), None);
    assert_eq!(store.running_loop_runs(10).unwrap().len(), 1);
    store
        .lock_connection()
        .unwrap()
        .execute("UPDATE runs SET phase='preparing'", [])
        .unwrap();
    assert!(
        store.running_loop_runs(10).unwrap().is_empty(),
        "a start in progress is the session worker's"
    );
}

#[test]
fn a_run_carries_the_launch_it_was_admitted_with() {
    let store = fixture(Some("enabled"), None);
    assert!(
        store.run_launch("user-1", "run-1").unwrap().is_none(),
        "a Run with no frozen launch has none"
    );
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET start_spec_json='{}',pursuit_deadline_at_ms=?1,start_attempt=2",
            [NOW + 5],
        )
        .unwrap();
    let launch = store.run_launch("user-1", "run-1").unwrap().unwrap();
    assert_eq!(
        (
            launch.spec_json.as_str(),
            launch.pursuit_deadline_at_ms,
            launch.start_attempt
        ),
        ("{}", NOW + 5, 2)
    );
    assert!(store.run_launch("user-2", "run-1").unwrap().is_none());
}
