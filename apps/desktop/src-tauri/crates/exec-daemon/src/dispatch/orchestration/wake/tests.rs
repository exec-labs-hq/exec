//! Daemon-level proof of the scheduler's effect ordering.
//!
//! The pure policy and the persistence are covered in `exec-domain`. What can
//! only be proven here is what the pump *does* with a decision: that a wake
//! is durably spent before a turn is attempted, and that a failed attempt
//! settles instead of spinning.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use exec_domain::orchestration::wake::{
    MAX_AUTONOMOUS_WAKES, WAKE_COOLDOWN_MS, WAKE_DEBOUNCE_MS,
};

use super::pump_wakes;
use crate::services::Services;

static NEXT_SCRATCH_ID: AtomicU64 = AtomicU64::new(0);

fn scratch_root() -> PathBuf {
    let unique = NEXT_SCRATCH_ID.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "execd-wake-{}-{}-{unique}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A booted daemon whose store holds one active run with an idle parent.
fn services_with_active_run() -> Services {
    let daemon = crate::boot::boot(&scratch_root()).expect("boot");
    let services = daemon.services.clone();
    services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','E','local','/tmp/x','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) VALUES('parent-1','thread-1','user-1','T','codex','generated','idle',1,1);
             INSERT INTO orchestration_runs(id,user_id,thread_id,parent_conversation_id,state,created_at_ms,updated_at_ms) VALUES('run-1','user-1','thread-1','parent-1','active',1,1);
             INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms) VALUES('worker-a','run-1','builtin_reviewer','Reviewer',0,'read_only','T','Do work.','active',1,1,1);
             INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms,ended_at_ms) VALUES('worker-a',1,0,'managed','codex','succeeded',0,1,1);",
        )
        .unwrap();
    // The seed rows use epoch timestamps for readability. Give the worker a
    // realistic "last seen" instant, or every fixture worker looks silent for
    // decades and trips stall detection the moment it is set running.
    let now = services.now_ms();
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET updated_at_ms = ?1 WHERE id='worker-a'",
            [now],
        )
        .unwrap();
    services
}

fn wake_row(services: &Services) -> Option<(i64, i64, i64, Option<String>)> {
    services
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT last_wake_at_ms, pending_mail_at_last_wake, wakes_in_window, last_skip_reason
             FROM orchestration_parent_wakes WHERE run_id='run-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .ok()
}

/// Put the fixture worker back into a live attempt.
///
/// The fixture ships a settled worker because most tests care about its
/// report. A run only anchors when something is outstanding, so tests about
/// pacing need live work first.
fn set_attempt_running(services: &Services) {
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_worker_attempts
             SET state='running', ended_at_ms=NULL WHERE worker_id='worker-a'",
            [],
        )
        .unwrap();
    let now = services.now_ms();
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET updated_at_ms = ?1 WHERE id='worker-a'",
            [now],
        )
        .unwrap();
}

fn paused_at(services: &Services) -> Option<i64> {
    services
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT paused_at_ms FROM orchestration_parent_wakes WHERE run_id='run-1'",
            [],
            |row| row.get(0),
        )
        .ok()
        .flatten()
}

/// Age both the wake anchor and the mailbox so the cooldown has passed and
/// the burst has settled, without sleeping.
fn advance(services: &Services, by_ms: i64) {
    let guard = services.store.lock_connection().unwrap();
    guard
        .execute(
            "UPDATE orchestration_parent_wakes
             SET last_wake_at_ms = last_wake_at_ms - ?1 WHERE run_id='run-1'",
            [by_ms],
        )
        .unwrap();
    guard
        .execute(
            "UPDATE orchestration_mailbox SET created_at_ms = created_at_ms - ?1",
            [by_ms],
        )
        .unwrap();
}

/// Drive the run to the point where it has a real wake clock.
///
/// The first pass only anchors; a run cannot be judged until elapsed time is
/// measurable. Tests that care about wake decisions start from here.
fn anchor(services: &Services) {
    pump_wakes(services);
    advance(services, WAKE_COOLDOWN_MS + 1);
}

#[test]
fn a_run_with_nothing_outstanding_is_never_woken() {
    let services = services_with_active_run();
    pump_wakes(&services);
    // No wake row at all: a dormant run must not even be anchored, or its
    // heartbeat would start ticking against work that does not exist.
    assert_eq!(wake_row(&services), None);
}

#[test]
fn an_unanchored_run_is_anchored_before_it_is_ever_judged() {
    // The regression this guards: without an anchor, every pass reads "last
    // woken now", so elapsed is always zero, the debounce never clears, and
    // the run can never wake at all.
    let services = services_with_active_run();
    services
        .store
        .mailbox_append("worker-a", 1, "report", "Done.", "key-1", 1)
        .unwrap();

    pump_wakes(&services);
    let (_, _, spent, skip) = wake_row(&services).expect("anchor row");
    assert_eq!(spent, 0, "anchoring must not spend budget");
    assert_eq!(skip.as_deref(), Some("anchored"));

    // With a real clock behind it, the next pass can reach a decision.
    advance(&services, WAKE_COOLDOWN_MS + 1);
    pump_wakes(&services);
    let (_, _, spent, _) = wake_row(&services).expect("wake row");
    assert_eq!(spent, 1, "an anchored run with new mail must wake");
}

#[test]
fn unread_mail_spends_a_wake_even_when_the_turn_cannot_be_delivered() {
    // No harness is bound in this test, so the send fails. The wake must
    // still be durably spent: recording after a successful send would let a
    // permanently unsendable parent be retried on every single tick.
    let services = services_with_active_run();
    services
        .store
        .mailbox_append("worker-a", 1, "report", "Done.", "key-1", 1)
        .unwrap();

    anchor(&services);
    pump_wakes(&services);

    let (_, pending_at_wake, spent, skip) = wake_row(&services).expect("wake was recorded");
    assert_eq!(spent, 1, "the wake must be spent before the turn is tried");
    assert_eq!(pending_at_wake, 1, "the briefed mail count must be stored");
    assert!(
        skip.as_deref().is_some_and(|r| r.starts_with("send_failed:")),
        "a failed delivery must be explained, got {skip:?}"
    );
}

#[test]
fn a_failed_delivery_does_not_spin_the_scheduler() {
    // Ten passes in a row, with the debounce never elapsing, must cost one
    // wake. This is the regression that would otherwise burn a parent's whole
    // budget in a few seconds.
    let services = services_with_active_run();
    services
        .store
        .mailbox_append("worker-a", 1, "report", "Done.", "key-1", 1)
        .unwrap();

    anchor(&services);
    for _ in 0..10 {
        pump_wakes(&services);
    }

    let (_, _, spent, _) = wake_row(&services).expect("wake was recorded");
    assert_eq!(spent, 1, "the debounce must coalesce repeated passes");
}

#[test]
fn the_budget_bounds_a_parent_that_can_never_receive_a_turn() {
    // The worst realistic case: mail keeps arriving, the parent can never be
    // delivered to, and the scheduler keeps running. The budget must cap the
    // total cost within one window rather than retrying forever.
    let services = services_with_active_run();
    anchor(&services);
    for index in 0..40 {
        services
            .store
            .mailbox_append(
                "worker-a",
                1,
                "progress",
                &format!("step {index}"),
                &format!("key-{index}"),
                1,
            )
            .unwrap();
        // Each pass is far enough apart to clear the debounce, so only the
        // budget is left to stop it.
        pump_wakes(&services);
        advance(&services, WAKE_COOLDOWN_MS + 1);
    }

    let (_, _, spent, _) = wake_row(&services).expect("wake was recorded");
    assert_eq!(
        spent, MAX_AUTONOMOUS_WAKES,
        "autonomous progress must stop at the ceiling"
    );
    assert!(
        paused_at(&services).is_some(),
        "hitting the ceiling must pause the run for a person"
    );

    // Still paused however long it waits. Only a person clears it.
    advance(&services, 365 * 24 * 60 * 60 * 1000);
    pump_wakes(&services);
    let (_, _, spent, _) = wake_row(&services).expect("wake row");
    assert_eq!(spent, MAX_AUTONOMOUS_WAKES, "the pause must not heal");

    // Continuing approves another batch.
    assert!(services.store.resume_parent_wakes("run-1", 1).unwrap());
    assert_eq!(paused_at(&services), None);
    pump_wakes(&services);
    let (_, _, spent, _) = wake_row(&services).expect("wake row");
    assert_eq!(spent, 1, "resuming restarts autonomous progress");
}

#[test]
fn a_burst_is_delivered_as_one_wake_after_the_debounce() {
    let services = services_with_active_run();
    // Anchoring only happens for a run with outstanding work, so the worker
    // has to be live before the clock can start.
    set_attempt_running(&services);
    anchor(&services);

    // Three finishes in quick succession. Nothing fires yet.
    for index in 0..3 {
        services
            .store
            .mailbox_append(
                "worker-a",
                1,
                "report",
                &format!("done {index}"),
                &format!("key-{index}"),
                services.now_ms(),
            )
            .unwrap();
        pump_wakes(&services);
    }
    let (_, _, spent, skip) = wake_row(&services).expect("wake row");
    assert_eq!(spent, 0, "a burst must not ping while it is gathering");
    assert_eq!(skip.as_deref(), Some("debouncing"));

    // Once the burst settles, exactly one wake covers all three.
    advance(&services, WAKE_DEBOUNCE_MS + 1);
    pump_wakes(&services);
    let (_, briefed, spent, _) = wake_row(&services).expect("wake row");
    assert_eq!(spent, 1, "one burst is one wake");
    assert_eq!(briefed, 3, "the wake must account for every entry in it");
}

#[test]
fn a_busy_parent_is_skipped_and_the_reason_is_recorded() {
    let services = services_with_active_run();
    services
        .store
        .mailbox_append("worker-a", 1, "report", "Done.", "key-1", 1)
        .unwrap();
    // Spend one wake so a row exists for the skip to annotate.
    anchor(&services);
    pump_wakes(&services);
    advance(&services, WAKE_COOLDOWN_MS + 1);

    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state='working' WHERE id='parent-1'",
            [],
        )
        .unwrap();
    pump_wakes(&services);

    let (_, _, spent, skip) = wake_row(&services).expect("wake row");
    assert_eq!(spent, 1, "a busy parent must not spend budget");
    assert_eq!(skip.as_deref(), Some("parent_busy"));
}

#[test]
fn acknowledging_everything_returns_the_run_to_silence() {
    let services = services_with_active_run();
    services
        .store
        .mailbox_append("worker-a", 1, "report", "Done.", "key-1", 1)
        .unwrap();
    anchor(&services);
    pump_wakes(&services);
    advance(&services, WAKE_COOLDOWN_MS + 1);

    let entries = services.store.mailbox_list("worker-a", Some(1), true).unwrap();
    for entry in &entries {
        services
            .store
            .mailbox_acknowledge_entry("worker-a", 1, &entry.entry_id, 2)
            .unwrap();
    }
    pump_wakes(&services);

    let (_, _, spent, skip) = wake_row(&services).expect("wake row");
    assert_eq!(spent, 1, "an acknowledged run must stop costing wakes");
    assert_eq!(skip.as_deref(), Some("nothing_outstanding"));
}
