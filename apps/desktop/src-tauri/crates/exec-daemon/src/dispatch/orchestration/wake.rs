//! The effect half of the wake scheduler: start a parent turn when policy
//! says to.
//!
//! Decisions live in `exec_domain::orchestration::wake` and are pure. This
//! module only gathers inputs, asks, and performs. Keeping the split sharp is
//! what makes every branch of the policy testable without a daemon, a
//! database, or a clock.

use exec_domain::harness_host::runtime::send_conversation_text;
use exec_domain::orchestration::wake::{
    WakeDecision, WakeReason, WakeSkip, briefing, decide,
};
use exec_domain::store::orchestration::WakeCandidate;

use crate::services::Services;

/// Active runs examined per pass.
///
/// A bound, not a target. The pass holds no lock between runs, but an
/// unbounded sweep on a machine with many runs would still make one tick
/// arbitrarily long.
const MAX_RUNS_PER_PASS: i64 = 32;

fn skip_label(skip: WakeSkip) -> &'static str {
    match skip {
        WakeSkip::NothingOutstanding => "nothing_outstanding",
        WakeSkip::ParentBusy => "parent_busy",
        WakeSkip::ParentUnavailable => "parent_unavailable",
        WakeSkip::CoolingDown => "cooling_down",
        WakeSkip::Debouncing => "debouncing",
        WakeSkip::NoMilestone => "no_milestone",
        WakeSkip::AwaitingHuman => "awaiting_human",
    }
}

/// One scheduler pass over every active run.
///
/// Never returns an error. A scheduler that can fail a tick is a scheduler
/// that can stop running, and the whole point of the heartbeat is that it
/// cannot. A failure on one run is recorded and the pass moves on.
pub fn pump_wakes(services: &Services) {
    let now_ms = services.now_ms();
    let Ok(candidates) = services.store.wake_candidates(MAX_RUNS_PER_PASS, now_ms) else {
        return;
    };
    for candidate in candidates {
        // An unanchored run has no measurable elapsed time yet. Start its
        // clock and judge it next pass; deciding now would compare against a
        // synthetic "woken just now" and debounce for ever.
        if !candidate.anchored {
            if candidate.inputs.has_outstanding_work {
                let _ = services.store.anchor_parent_wake(&candidate.run_id, now_ms);
            }
            continue;
        }
        match decide(&candidate.inputs) {
            // Reaching the ceiling is not an ordinary skip. It is a state
            // the run stays in, and a person has to see it, so it is
            // recorded as a pause and announced once.
            WakeDecision::Skip(WakeSkip::AwaitingHuman) => {
                if services
                    .store
                    .pause_parent_wakes(&candidate.run_id, now_ms)
                    .unwrap_or(false)
                {
                    exec_domain::orchestration::events::notify_changed_with_sink(
                        services.events.as_ref(),
                        &candidate.thread_id,
                    );
                }
            }
            WakeDecision::Skip(skip) => {
                let _ = services.store.record_parent_wake_skip(
                    &candidate.run_id,
                    skip_label(skip),
                    now_ms,
                );
            }
            WakeDecision::Wake(reason) => wake_parent(services, &candidate, reason, now_ms),
        }
    }
}

/// Record the wake, then start the turn.
///
/// Deliberately in that order. Recording first means a send that fails costs
/// one skipped cycle, and the heartbeat picks it up later. Sending first
/// would mean a crash between the two leaves the wake unrecorded and
/// immediately repeatable, which is the loop the budget exists to prevent.
fn wake_parent(
    services: &Services,
    candidate: &WakeCandidate,
    reason: WakeReason,
    now_ms: i64,
) {
    if services
        .store
        .record_parent_wake(
            &candidate.run_id,
            candidate.counts.pending_mail,
            candidate.counts.stalled,
            now_ms,
        )
        .is_err()
    {
        return;
    }

    let text = briefing(&candidate.thread_id, &candidate.counts, reason);
    let sent = services.runtime.block_on(send_conversation_text(
        services.harness.clone(),
        services.tasks.clone(),
        candidate.user_id.clone(),
        candidate.parent_conversation_id.clone(),
        text,
        None,
    ));
    if let Err(error) = sent {
        // The parent could not be given a turn. The wake is already spent, so
        // this cannot spin; the next heartbeat tries again. Recorded so a
        // silent run can be explained afterwards.
        let _ = services.store.record_parent_wake_skip(
            &candidate.run_id,
            &format!("send_failed:{}", error.code),
            now_ms,
        );
        return;
    }
    exec_domain::orchestration::events::notify_changed_with_sink(
        services.events.as_ref(),
        &candidate.thread_id,
    );
}

#[cfg(test)]
#[path = "wake/tests.rs"]
mod tests;
