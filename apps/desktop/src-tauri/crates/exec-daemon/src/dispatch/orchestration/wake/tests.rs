//! Daemon-level proof of the scheduler's effect ordering.
//!
//! The pure policy and the persistence are covered in `exec-domain`. What can
//! only be proven here is what the pump *does* with a decision: that a wake
//! is durably spent before a turn is attempted, and that a failed attempt
//! settles instead of spinning.

use exec_domain::orchestration::wake::{MAX_AUTONOMOUS_WAKES, WAKE_COOLDOWN_MS, WAKE_DEBOUNCE_MS};

use super::test_support::{
    advance, anchor, paused_at, services_with_active_run, set_attempt_running, wake_row,
};
use super::{bounded_text, direct_parent_ready, pump_wakes, render_parent_update_from_delivery};
use exec_domain::store::orchestration::{
    DeliveryStatus, DirectParentWakeCandidate, MailboxEntry, ReportKind, ResultSource,
};

fn direct_candidate() -> DirectParentWakeCandidate {
    DirectParentWakeCandidate {
        run_id: "run-1".to_string(),
        parent_worker_id: "orchestrator-1".to_string(),
        generation: 1,
        user_id: "user-1".to_string(),
        thread_id: "thread-1".to_string(),
        conversation_id: Some("conversation-1".to_string()),
        conversation_state: Some("ready".to_string()),
        pending_mail: 1,
        oldest_mail_at_ms: 1,
        last_wake_at_ms: None,
        pending_mail_at_last_wake: None,
    }
}

#[test]
fn a_direct_parent_wakes_only_when_its_own_mail_is_settled_and_it_is_idle() {
    let mut candidate = direct_candidate();
    assert!(direct_parent_ready(&candidate, WAKE_DEBOUNCE_MS + 1));

    // A parent whose conversation cannot receive a turn is never eligible.
    candidate.conversation_state = Some("working".to_string());
    assert!(!direct_parent_ready(&candidate, WAKE_DEBOUNCE_MS + 1));

    // A parent that was woken must respect the cooldown before it is woken
    // again. Cooldown paces retries; it is not the authority on eligibility.
    candidate.conversation_state = Some("ready".to_string());
    candidate.last_wake_at_ms = Some(1);
    candidate.pending_mail_at_last_wake = Some(1);
    assert!(!direct_parent_ready(&candidate, WAKE_DEBOUNCE_MS + 1));

    // Once the cooldown has elapsed and unacknowledged mail remains, the
    // parent is eligible again regardless of how the count compares to the
    // previous wake.
    assert!(direct_parent_ready(
        &candidate,
        WAKE_COOLDOWN_MS + WAKE_DEBOUNCE_MS + 1
    ));
}

#[test]
fn equal_count_replacement_still_wakes_the_direct_parent() {
    // Regression for the ABA wake-loss defect. The candidate query only ever
    // returns *unacknowledged* mail, each row acknowledged by its immutable
    // entry_id once the parent consumes it. So a parent that acknowledged two
    // start notices and then received two different final reports has the same
    // unread count as at its previous wake, yet it has genuinely new work.
    //
    // Eligibility must therefore be driven by the presence of unconsumed
    // events (event identity), never by comparing the current unread count to
    // the count recorded at the last wake. Before the fix, the count guard
    // (pending_mail > pending_mail_at_last_wake) left this parent asleep.
    let mut candidate = direct_candidate();
    candidate.conversation_state = Some("ready".to_string());
    candidate.last_wake_at_ms = Some(1);
    // The previous wake briefed two start notices; the parent then
    // acknowledged them, and two new reports have arrived since.
    candidate.pending_mail = 2;
    candidate.pending_mail_at_last_wake = Some(2);
    // Fresh mail resets the debounce clock; the oldest new entry is recent.
    candidate.oldest_mail_at_ms = 1;
    assert!(
        direct_parent_ready(&candidate, WAKE_COOLDOWN_MS + WAKE_DEBOUNCE_MS + 1),
        "an equal unread count of new events must still resume the parent"
    );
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
        skip.as_deref()
            .is_some_and(|r| r.starts_with("send_failed:")),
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

/// Put the parent back in a deliverable-looking state. A failed resume marks
/// the parent `failed`, which by itself stops further wakes; the budget exists
/// for a parent that keeps looking ready while every send still fails, such
/// as one a person or a repair keeps reviving.
fn revive_parent(services: &crate::services::Services) {
    services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET state='idle' WHERE id='parent-1'",
            [],
        )
        .unwrap();
}

#[test]
fn a_parent_that_cannot_be_resumed_stops_costing_wakes() {
    // The fixture parent has no native session, so its first send fails and
    // marks it failed. Later passes must see it as unavailable and spend
    // nothing, however much time passes or mail arrives.
    let services = services_with_active_run();
    anchor(&services);
    for index in 0..5 {
        services
            .store
            .mailbox_append(
                "worker-a",
                1,
                "progress",
                "step",
                &format!("key-{index}"),
                1,
            )
            .unwrap();
        pump_wakes(&services);
        advance(&services, WAKE_COOLDOWN_MS + 1);
    }

    let (_, _, spent, skip) = wake_row(&services).expect("wake was recorded");
    assert_eq!(
        spent, 1,
        "only the attempt that found the parent broken is spent"
    );
    assert_eq!(skip.as_deref(), Some("parent_unavailable"));
    assert_eq!(
        paused_at(&services),
        None,
        "an unavailable parent is not a budget pause"
    );
}

#[test]
fn the_budget_bounds_a_parent_that_can_never_receive_a_turn() {
    // The worst realistic case: mail keeps arriving, the parent keeps looking
    // ready but can never be delivered to, and the scheduler keeps running.
    // The budget must cap the total cost within one window rather than
    // retrying forever.
    let services = services_with_active_run();
    anchor(&services);
    for index in 0..40 {
        revive_parent(&services);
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
    revive_parent(&services);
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

    let entries = services
        .store
        .mailbox_list("worker-a", Some(1), true)
        .unwrap();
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

#[test]
fn a_parent_turn_carries_the_durable_report_without_a_shell_read() {
    let entry = MailboxEntry {
        entry_id: "entry-1".to_string(),
        worker_id: "worker-a".to_string(),
        generation: 1,
        sequence: 1,
        kind: "report".to_string(),
        payload_text: "short mailbox notice".to_string(),
        created_at_ms: 1,
        delivered_at_ms: None,
        acknowledged_at_ms: None,
    };
    let delivery = DeliveryStatus {
        result_source: ResultSource::Fallback,
        current_report_id: Some("report-1".to_string()),
        current_report_revision: Some(2),
        current_report_kind: Some(ReportKind::Final),
        current_report_summary: Some("The complete captured final answer.".to_string()),
    };

    assert_eq!(
        render_parent_update_from_delivery(&entry, Some(&delivery)),
        "Captured final answer from worker-a: The complete captured final answer.",
    );
}

#[test]
fn a_parent_update_has_a_fixed_context_bound() {
    let rendered = bounded_text(&"x".repeat(1_500));
    assert!(rendered.ends_with(" [truncated]"));
    assert_eq!(rendered.chars().count(), 1_200);
}
