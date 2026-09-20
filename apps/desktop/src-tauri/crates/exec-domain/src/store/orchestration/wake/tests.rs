use super::*;
use crate::orchestration::wake::{
    decide, WakeDecision, WakeReason, WakeSkip, MAX_AUTONOMOUS_WAKES, WAKE_COOLDOWN_MS,
    WAKE_DEBOUNCE_MS, WORKER_STALL_AFTER_MS,
};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@e.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','E','local','/tmp/x','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) VALUES('parent-1','thread-1','user-1','T','codex','generated','idle',1,1);
             INSERT INTO goals(id,user_id,organization_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms) VALUES('goal-1','user-1','','repo-1','goal-1','EXE-1','T','chat',1,1);
             INSERT INTO runs(id,goal_id,user_id,organization_id,repository_id,attempt_no,trigger,thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,report_timestamp_ms,created_at_ms,updated_at_ms) VALUES('run-1','goal-1','user-1','','repo-1',1,'chat','thread-1','parent-1','running','Do work.',3600,1,1,1);",
        )
        .unwrap();
    store
}

fn set_parent_state(store: &Store, state: &str) {
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state = ?1 WHERE id = 'parent-1'",
            params![state],
        )
        .unwrap();
}

/// A worker with a live or settled attempt, so outstanding-work counting can
/// be exercised against real rows rather than a mocked number.
///
/// The schema requires a terminal attempt to carry an end time, so this sets
/// one for exactly those states and leaves it null otherwise.
fn worker(store: &Store, id: &str, attempt_state: &str) {
    let terminal = matches!(attempt_state, "succeeded" | "failed" | "stopped");
    let ended_at_ms = terminal.then_some(NOW);
    let guard = store.lock_connection().unwrap();
    guard
        .execute(
            "INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms)
             VALUES(?1,'run-1','builtin_reviewer','Reviewer',0,'read_only','T','Do work.','active',1,?2,?2)",
            params![id, NOW],
        )
        .unwrap();
    guard
        .execute(
            "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms,ended_at_ms)
             VALUES(?1,1,0,'managed','codex',?2,0,?3,?4)",
            params![id, attempt_state, NOW, ended_at_ms],
        )
        .unwrap();
}

fn only_candidate(store: &Store, now_ms: i64) -> WakeCandidate {
    let mut candidates = store.wake_candidates(10, now_ms).unwrap();
    assert_eq!(candidates.len(), 1, "expected exactly one active run");
    candidates.remove(0)
}

#[test]
fn a_run_with_no_work_is_reported_as_having_nothing_outstanding() {
    let store = fixture();
    let candidate = only_candidate(&store, NOW);
    assert!(!candidate.inputs.has_outstanding_work);
    assert_eq!(candidate.counts.working, 0);
}

#[test]
fn a_live_worker_makes_the_run_outstanding() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    let candidate = only_candidate(&store, NOW);
    assert!(candidate.inputs.has_outstanding_work);
    assert_eq!(candidate.counts.working, 1);
    assert_eq!(candidate.counts.settled, 0);
}

#[test]
fn a_settled_worker_with_unread_mail_keeps_the_run_outstanding() {
    // The worker is done, but nobody has read its report. That is precisely
    // the state a wake exists to resolve.
    let store = fixture();
    worker(&store, "worker-a", "succeeded");
    store
        .mailbox_append("worker-a", 1, "report", "All done.", "key-1", NOW)
        .unwrap();
    let candidate = only_candidate(&store, NOW);
    assert!(candidate.inputs.has_outstanding_work);
    assert_eq!(candidate.counts.settled, 1);
    assert_eq!(candidate.counts.pending_mail, 1);
}

#[test]
fn a_fully_acknowledged_run_goes_dormant() {
    let store = fixture();
    worker(&store, "worker-a", "succeeded");
    store
        .mailbox_append("worker-a", 1, "report", "All done.", "key-1", NOW)
        .unwrap();
    let entries = store.mailbox_list("worker-a", Some(1), true).unwrap();
    store
        .mailbox_acknowledge_entry("worker-a", 1, &entries[0].entry_id, NOW)
        .unwrap();

    let candidate = only_candidate(&store, NOW);
    assert!(!candidate.inputs.has_outstanding_work);
    assert_eq!(
        decide(&candidate.inputs),
        WakeDecision::Skip(WakeSkip::NothingOutstanding)
    );
}

#[test]
fn parent_conversation_state_maps_onto_availability() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    for (state, expected) in [
        ("idle", ParentAvailability::Ready),
        ("ready", ParentAvailability::Ready),
        ("working", ParentAvailability::Busy),
        ("waiting", ParentAvailability::Unavailable),
        ("failed", ParentAvailability::Unavailable),
        ("closed", ParentAvailability::Unavailable),
        ("creating", ParentAvailability::Unavailable),
    ] {
        set_parent_state(&store, state);
        let candidate = only_candidate(&store, NOW);
        assert_eq!(candidate.inputs.parent, expected, "state {state}");
    }
}

#[test]
fn a_run_that_was_never_woken_does_not_start_an_overdue_heartbeat() {
    // The regression this guards: defaulting last_wake to zero makes every
    // brand-new run look decades overdue and wake instantly for work the
    // parent delegated moments ago.
    let store = fixture();
    worker(&store, "worker-a", "running");
    let candidate = only_candidate(&store, NOW);
    assert!(!candidate.anchored, "a fresh run has no real wake clock yet");
    assert_eq!(candidate.inputs.last_wake_at_ms, NOW);
    assert!(matches!(
        decide(&candidate.inputs),
        WakeDecision::Skip(_)
    ));
}

#[test]
fn anchoring_starts_the_clock_without_spending_budget() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    store.anchor_parent_wake("run-1", NOW).unwrap();

    let candidate = only_candidate(&store, NOW + 1);
    assert!(candidate.anchored);
    assert_eq!(candidate.inputs.last_wake_at_ms, NOW);
    assert_eq!(candidate.inputs.autonomous_wakes, 0, "anchoring is free");
}

#[test]
fn anchoring_never_overwrites_a_real_wake() {
    // Anchoring is first-write-wins. A second anchor must not reset the
    // clock or erase spent budget, or a restart loop would clear the guard.
    let store = fixture();
    worker(&store, "worker-a", "running");
    store.record_parent_wake("run-1", 5, 0, NOW).unwrap();
    store.anchor_parent_wake("run-1", NOW + 10_000).unwrap();

    let candidate = only_candidate(&store, NOW + 10_001);
    assert_eq!(candidate.inputs.last_wake_at_ms, NOW);
    assert_eq!(candidate.inputs.pending_mail_at_last_wake, 5);
    assert_eq!(candidate.inputs.autonomous_wakes, 1);
}

#[test]
fn mail_that_arrived_before_the_anchor_can_still_wake_the_parent() {
    // Anchoring records zero briefed mail on purpose. Existing unread mail
    // provably has not been delivered by this scheduler, so it must remain
    // able to trigger a wake rather than being silently written off.
    let store = fixture();
    worker(&store, "worker-a", "succeeded");
    store
        .mailbox_append("worker-a", 1, "report", "Done.", "key-1", NOW)
        .unwrap();
    store.anchor_parent_wake("run-1", NOW).unwrap();

    let later = NOW + WAKE_COOLDOWN_MS + 1;
    let candidate = only_candidate(&store, later);
    assert_eq!(
        decide(&candidate.inputs),
        WakeDecision::Wake(WakeReason::Milestone)
    );
}

#[test]
fn recording_a_wake_persists_the_anchor_and_spends_budget() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    store.record_parent_wake("run-1", 2, 1, NOW).unwrap();

    let candidate = only_candidate(&store, NOW + 1);
    assert_eq!(candidate.inputs.last_wake_at_ms, NOW);
    assert_eq!(candidate.inputs.pending_mail_at_last_wake, 2);
    assert_eq!(candidate.inputs.stalled_workers_at_last_wake, 1);
    assert_eq!(candidate.inputs.autonomous_wakes, 1);
}

#[test]
fn the_budget_accumulates_and_never_heals_by_itself() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    for index in 0..MAX_AUTONOMOUS_WAKES {
        store
            .record_parent_wake("run-1", 0, 0, NOW + index)
            .unwrap();
    }
    let spent = only_candidate(&store, NOW + MAX_AUTONOMOUS_WAKES);
    assert_eq!(spent.inputs.autonomous_wakes, MAX_AUTONOMOUS_WAKES);
    assert_eq!(
        decide(&spent.inputs),
        WakeDecision::Skip(WakeSkip::AwaitingHuman)
    );

    // A year later it is still paused. Only a person clears this.
    let much_later = only_candidate(&store, NOW + 365 * 24 * 60 * 60 * 1000);
    assert_eq!(
        decide(&much_later.inputs),
        WakeDecision::Skip(WakeSkip::AwaitingHuman)
    );
}

#[test]
fn pausing_is_recorded_once_and_resuming_clears_the_budget() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    for index in 0..MAX_AUTONOMOUS_WAKES {
        store
            .record_parent_wake("run-1", 0, 0, NOW + index)
            .unwrap();
    }

    assert!(store.pause_parent_wakes("run-1", NOW).unwrap());
    // Idempotent: the original pause moment is kept so the UI can say how
    // long the run has been waiting.
    assert!(!store.pause_parent_wakes("run-1", NOW + 5_000).unwrap());
    assert_eq!(
        only_candidate(&store, NOW + 6_000).paused_at_ms,
        Some(NOW)
    );

    assert!(store.resume_parent_wakes("run-1", NOW + 10_000).unwrap());
    let resumed = only_candidate(&store, NOW + 10_001);
    assert_eq!(resumed.paused_at_ms, None);
    assert_eq!(resumed.inputs.autonomous_wakes, 0);
    // Resuming approves more progress; it does not license an instant ping.
    assert_eq!(
        resumed.inputs.last_wake_at_ms,
        NOW + MAX_AUTONOMOUS_WAKES - 1
    );
}

#[test]
fn a_silent_running_worker_becomes_a_stall_after_the_threshold() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    // Just inside the threshold: still considered alive.
    let fresh = only_candidate(&store, NOW + WORKER_STALL_AFTER_MS - 1);
    assert_eq!(fresh.inputs.stalled_workers, 0);

    // Past it, silence is itself the milestone.
    let stale = only_candidate(&store, NOW + WORKER_STALL_AFTER_MS + 1);
    assert_eq!(stale.inputs.stalled_workers, 1);
    assert_eq!(stale.counts.stalled, 1);
}

#[test]
fn a_settled_worker_is_never_counted_as_stalled() {
    // Only running work can stall. A finished worker is silent by nature and
    // reporting it would wake the orchestrator for a non-event forever.
    let store = fixture();
    worker(&store, "worker-a", "succeeded");
    let candidate = only_candidate(&store, NOW + 10 * WORKER_STALL_AFTER_MS);
    assert_eq!(candidate.inputs.stalled_workers, 0);
}

#[test]
fn the_oldest_unread_entry_anchors_the_debounce() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    store
        .mailbox_append("worker-a", 1, "progress", "one", "k1", NOW)
        .unwrap();
    store
        .mailbox_append("worker-a", 1, "progress", "two", "k2", NOW + 9_000)
        .unwrap();

    let candidate = only_candidate(&store, NOW + 10_000);
    assert_eq!(
        candidate.inputs.oldest_unread_mail_at_ms,
        Some(NOW),
        "the burst must be timed from its first entry, not its last"
    );
    let _ = WAKE_DEBOUNCE_MS;
}

#[test]
fn wake_state_survives_being_reread_and_drives_a_real_decision() {
    // End to end through the store: mail arrives, the debounce elapses, and
    // the scheduler reaches a wake using only persisted facts.
    let store = fixture();
    worker(&store, "worker-a", "succeeded");
    store.record_parent_wake("run-1", 0, 0, NOW).unwrap();
    store
        .mailbox_append("worker-a", 1, "report", "Done.", "key-1", NOW)
        .unwrap();

    let later = NOW + WAKE_COOLDOWN_MS + 1;
    let candidate = only_candidate(&store, later);
    assert_eq!(
        decide(&candidate.inputs),
        WakeDecision::Wake(WakeReason::Milestone)
    );
}

#[test]
fn a_settled_run_is_not_a_candidate_at_all() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='settled', outcome='succeeded', acknowledged_at_ms=?1 WHERE id='run-1'",
            params![NOW],
        )
        .unwrap();
    assert!(store.wake_candidates(10, NOW).unwrap().is_empty());
}

#[test]
fn a_skip_reason_is_recorded_without_inventing_a_wake_anchor() {
    let store = fixture();
    worker(&store, "worker-a", "running");
    // No wake row yet: the skip must not create one, or it would anchor the
    // heartbeat to an arbitrary moment.
    store
        .record_parent_wake_skip("run-1", "parent_busy", NOW)
        .unwrap();
    let stored: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM orchestration_parent_wakes WHERE run_id='run-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, 0);

    // Once a wake exists, the reason is retained for diagnosis.
    store.record_parent_wake("run-1", 0, 0, NOW).unwrap();
    store
        .record_parent_wake_skip("run-1", "parent_busy", NOW + 1)
        .unwrap();
    let reason: Option<String> = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT last_skip_reason FROM orchestration_parent_wakes WHERE run_id='run-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(reason.as_deref(), Some("parent_busy"));
}
