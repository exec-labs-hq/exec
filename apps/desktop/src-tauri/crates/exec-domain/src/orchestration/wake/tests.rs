use super::*;

const NOW: i64 = 1_700_000_000_000;

/// A run with live work, an idle parent, and one settled burst of mail that
/// has already waited out the debounce. Every test starts from something that
/// *would* wake, then breaks one thing, so a failure names the rule that
/// actually changed.
fn wakeable() -> WakeInputs {
    WakeInputs {
        parent: ParentAvailability::Ready,
        parent_gone: false,
        pending_mail: 1,
        pending_mail_at_last_wake: 0,
        oldest_unread_mail_at_ms: Some(NOW - WAKE_DEBOUNCE_MS),
        stalled_workers: 0,
        stalled_workers_at_last_wake: 0,
        has_outstanding_work: true,
        last_wake_at_ms: NOW - WAKE_COOLDOWN_MS,
        autonomous_wakes: 0,
        now_ms: NOW,
    }
}

// -- the milestone rule ------------------------------------------------------

#[test]
fn a_finished_worker_wakes_the_orchestrator() {
    assert_eq!(
        decide(&wakeable()),
        WakeDecision::Wake(WakeReason::Milestone)
    );
}

#[test]
fn nothing_happening_never_wakes_anyone() {
    // The rule that matters most: there is no periodic check-in. Live work,
    // an idle parent, full budget, cooldown long past - and still silence,
    // because nothing has actually happened.
    let inputs = WakeInputs {
        pending_mail: 0,
        pending_mail_at_last_wake: 0,
        oldest_unread_mail_at_ms: None,
        last_wake_at_ms: NOW - 30 * 24 * 60 * 60 * 1000,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::NoMilestone));
}

#[test]
fn a_dormant_run_is_never_woken() {
    let inputs = WakeInputs {
        has_outstanding_work: false,
        pending_mail: 99,
        ..wakeable()
    };
    assert_eq!(
        decide(&inputs),
        WakeDecision::Skip(WakeSkip::NothingOutstanding)
    );
}

#[test]
fn reading_without_acknowledging_does_not_wake_forever() {
    let inputs = WakeInputs {
        pending_mail: 3,
        pending_mail_at_last_wake: 3,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::NoMilestone));
}

// -- guardrail 1: debounce ---------------------------------------------------

#[test]
fn a_burst_of_finishes_is_gathered_into_one_wake() {
    // Three workers finish seconds apart. Nothing fires until the burst has
    // settled, and then exactly one wake covers all of them.
    let first_finish = NOW;
    let mut inputs = WakeInputs {
        pending_mail: 1,
        oldest_unread_mail_at_ms: Some(first_finish),
        now_ms: first_finish + 1_000,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::Debouncing));

    inputs.pending_mail = 2;
    inputs.now_ms = first_finish + 5_000;
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::Debouncing));

    inputs.pending_mail = 3;
    inputs.now_ms = first_finish + 12_000;
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::Debouncing));

    // Debounce elapsed from the FIRST finish, so all three land together.
    inputs.now_ms = first_finish + WAKE_DEBOUNCE_MS;
    assert_eq!(decide(&inputs), WakeDecision::Wake(WakeReason::Milestone));
}

#[test]
fn continuous_activity_cannot_postpone_a_wake_for_ever() {
    // Measuring from the oldest unbriefed event, not the newest, is what
    // stops a steady stream of reports from starving the orchestrator.
    let inputs = WakeInputs {
        oldest_unread_mail_at_ms: Some(NOW - 10 * WAKE_DEBOUNCE_MS),
        pending_mail: 50,
        now_ms: NOW,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Wake(WakeReason::Milestone));
}

// -- guardrail 2: cooldown ---------------------------------------------------

#[test]
fn two_wakes_are_never_closer_than_the_cooldown() {
    let inputs = WakeInputs {
        last_wake_at_ms: NOW - WAKE_COOLDOWN_MS + 1,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::CoolingDown));

    let later = WakeInputs {
        last_wake_at_ms: NOW - WAKE_COOLDOWN_MS,
        ..wakeable()
    };
    assert_eq!(decide(&later), WakeDecision::Wake(WakeReason::Milestone));
}

#[test]
fn the_cooldown_outranks_even_a_stalled_worker() {
    // A stall is urgent but not urgent enough to interrupt the pacing that
    // keeps the experience calm. It will fire one cooldown later.
    let inputs = WakeInputs {
        stalled_workers: 1,
        last_wake_at_ms: NOW - 1_000,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::CoolingDown));
}

#[test]
fn a_clock_that_moves_backwards_cannot_force_a_wake() {
    let inputs = WakeInputs {
        last_wake_at_ms: NOW + WAKE_COOLDOWN_MS,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::CoolingDown));
}

// -- guardrail 3: turn boundary ----------------------------------------------

#[test]
fn a_busy_parent_is_never_interrupted() {
    let inputs = WakeInputs {
        parent: ParentAvailability::Busy,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::ParentBusy));
}

#[test]
fn a_parent_blocked_on_a_person_is_not_woken() {
    let inputs = WakeInputs {
        parent: ParentAvailability::Unavailable,
        ..wakeable()
    };
    assert_eq!(
        decide(&inputs),
        WakeDecision::Skip(WakeSkip::ParentUnavailable)
    );
}

// -- guardrail 4: hard budget ------------------------------------------------

#[test]
fn autonomous_progress_stops_and_asks_after_the_budget() {
    let inputs = WakeInputs {
        autonomous_wakes: MAX_AUTONOMOUS_WAKES,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::AwaitingHuman));
}

#[test]
fn the_budget_does_not_heal_with_time() {
    // The difference between this and a rate limit. However long the run
    // waits, it stays paused until a person continues it, because the whole
    // point is that somebody looks at what fifteen steps produced.
    let inputs = WakeInputs {
        autonomous_wakes: MAX_AUTONOMOUS_WAKES,
        last_wake_at_ms: NOW - 365 * 24 * 60 * 60 * 1000,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::AwaitingHuman));
}

#[test]
fn the_last_allowed_wake_still_fires() {
    // Off-by-one guard: the budget is a ceiling on wakes taken, so the
    // fifteenth must be delivered and the sixteenth refused.
    let inputs = WakeInputs {
        autonomous_wakes: MAX_AUTONOMOUS_WAKES - 1,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Wake(WakeReason::Milestone));
}

// -- stalls ------------------------------------------------------------------

#[test]
fn a_newly_stalled_worker_is_a_milestone() {
    // A worker that dies without settling writes no mail at all. Silence
    // past the threshold is the only evidence that exists.
    let inputs = WakeInputs {
        pending_mail: 0,
        pending_mail_at_last_wake: 0,
        oldest_unread_mail_at_ms: None,
        stalled_workers: 1,
        stalled_workers_at_last_wake: 0,
        ..wakeable()
    };
    assert_eq!(
        decide(&inputs),
        WakeDecision::Wake(WakeReason::StalledWorker)
    );
}

#[test]
fn the_same_stalled_worker_does_not_wake_twice() {
    let inputs = WakeInputs {
        pending_mail: 0,
        pending_mail_at_last_wake: 0,
        oldest_unread_mail_at_ms: None,
        stalled_workers: 1,
        stalled_workers_at_last_wake: 1,
        ..wakeable()
    };
    assert_eq!(decide(&inputs), WakeDecision::Skip(WakeSkip::NoMilestone));
}

#[test]
fn a_stall_is_not_delayed_by_the_mail_debounce() {
    // Silence has already waited fifteen minutes to be noticed. Making it
    // wait for a mail burst it is not part of would be nonsense.
    let inputs = WakeInputs {
        pending_mail: 0,
        pending_mail_at_last_wake: 0,
        oldest_unread_mail_at_ms: Some(NOW),
        stalled_workers: 2,
        stalled_workers_at_last_wake: 1,
        ..wakeable()
    };
    assert_eq!(
        decide(&inputs),
        WakeDecision::Wake(WakeReason::StalledWorker)
    );
}

// -- briefings ---------------------------------------------------------------

#[test]
fn a_briefing_summarises_and_never_carries_worker_output() {
    let counts = WakeCounts {
        settled: 2,
        needs_parent: 1,
        working: 3,
        queued: 1,
        pending_mail: 3,
        stalled: 0,
    };
    let text = briefing("thread-1", &counts, WakeReason::Milestone);
    assert!(text.contains("2 finished"));
    assert!(text.contains("1 waiting on you"));
    assert!(text.contains("execctl delegate list --thread thread-1"));
    assert!(text.contains("--ack"));
    assert!(
        text.len() < 800,
        "briefing grew too large: {} bytes",
        text.len()
    );
}

#[test]
fn a_stall_briefing_tells_the_orchestrator_to_check_then_stop() {
    let counts = WakeCounts {
        working: 1,
        stalled: 1,
        ..WakeCounts::default()
    };
    let text = briefing("t", &counts, WakeReason::StalledWorker);
    assert!(text.contains("gone quiet"));
    assert!(text.contains("delegate message"));
    assert!(text.contains("delegate stop --worker"));
    assert_ne!(
        text,
        briefing("t", &counts, WakeReason::Milestone),
        "a stall must not read like an ordinary milestone"
    );
}
