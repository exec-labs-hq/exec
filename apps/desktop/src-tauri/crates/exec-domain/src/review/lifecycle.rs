//! Durable stop and settlement operations shared by commands and recovery.

use super::*;

/// Stop the selected runs, in memory and durably.
///
/// Signalling the registry is only half of Stop. A run that no task in this
/// process is driving - queued behind session admission, or left by an earlier
/// process epoch - would never reach a terminal state from a signal alone, and
/// its batch would read as running for as long as the person kept looking at
/// it. The journal is the list of runs this account owns, so every selected run
/// is also settled in the store that owns it.
///
/// Both halves are compare-and-set. A run its own task settles a moment later
/// keeps the outcome it earned, and a run this settles first is not restarted
/// by the task that finds it already terminal.
pub async fn stop_runs(
    coordinator: &Arc<ReviewCoordinator>,
    user_id: &str,
    selects: impl Fn(&RunRecord) -> bool,
) {
    let Ok(journaled) = coordinator.store.journaled_runs_for_user(user_id) else {
        return;
    };
    for record in journaled.into_iter().filter(|record| selects(record)) {
        // Ask the live task first: it owns closing the session, and a run that
        // can stop cleanly should.
        coordinator.signal_stop(&record.run_id, Some(user_id));
        if coordinator.is_live(&record.run_id) {
            continue;
        }
        settle_unowned_run(coordinator, &record, ReviewReason::Stopped).await;
    }
}

/// Settle one run that no task in this process is driving.
///
/// Used by Stop and by restart recovery, which face the same problem from
/// different directions: a durable run whose owner is gone. Whichever store
/// owns the run applies the transition, so a run that already settled keeps its
/// outcome and this call changes nothing.
pub(super) async fn settle_unowned_run(
    coordinator: &Arc<ReviewCoordinator>,
    record: &RunRecord,
    reason: ReviewReason,
) {
    // Three outcomes, not two. The run reached a terminal state here, it was
    // already terminal, or the owning store could not be reached - and only the
    // last one is a reason to keep the journal row alive for another attempt.
    let answered = coordinator
        .store
        .settle_workspace_review_run(
            &record.run_id,
            reason.run_state(),
            Some(reason.as_str()),
            &[],
        )
        .is_ok();
    if answered {
        retire_run(coordinator, record).await;
    }
    emit_review(
        coordinator.events.as_ref(),
        ReviewChanged {
            scope: "workspace",
            scope_id: record.scope_id.clone(),
            batch_id: record.batch_id.clone(),
            run_id: Some(record.run_id.clone()),
            phase: "settled",
        },
    );
}
