//! Top-level restart reconciliation for review state.

use super::*;

/// Answer or erase everything an earlier process epoch left open.
///
/// Two rules make this safe to run at any time. Nothing from an earlier epoch
/// is live, so no session has to be probed. And every settlement is a
/// compare-and-set in its owning store, so reconciling a run that already
/// settled changes nothing.
pub async fn reconcile(coordinator: Arc<ReviewCoordinator>, user_id: String) {
    reconcile_unconfirmed_plan_admissions(&coordinator, &user_id).await;

    // A workspace admission without a durable local batch cannot be resumed:
    // the process that knew its capture context is gone. Plan intents are
    // different: their exact service request is replayed above, so they remain
    // pending while that authenticated call is temporarily unavailable.
    let unconfirmed_plan_batches: HashSet<String> = coordinator
        .store
        .journaled_runs_for_user(&user_id)
        .unwrap_or_default()
        .into_iter()
        .filter(|record| record.scope == ReviewScope::Plan && !record.domain_admitted)
        .map(|record| record.batch_id)
        .collect();
    if let Ok(pending) = coordinator.store.unsettled_review_admissions(&user_id) {
        for record in pending {
            if record.scope == ReviewScope::Plan
                && unconfirmed_plan_batches.contains(&record.requested_batch_id)
            {
                continue;
            }
            let settled = coordinator
                .store
                .settle_review_admission(
                    &record.operation_id,
                    false,
                    Some(ReviewReason::Interrupted.as_str()),
                )
                .unwrap_or(false);
            if settled {
                emit_review(
                    coordinator.events.as_ref(),
                    ReviewChanged {
                        scope: match record.scope {
                            ReviewScope::Plan => "plan",
                            ReviewScope::Workspace => "workspace",
                        },
                        scope_id: record.scope_id,
                        batch_id: record.requested_batch_id,
                        run_id: None,
                        phase: "failed",
                    },
                );
            }
        }
    }
    if let Ok(stale) = coordinator
        .store
        .stale_review_runs(&user_id, &coordinator.process_epoch)
    {
        for record in stale {
            if record.scope == ReviewScope::Plan && !record.domain_admitted {
                continue;
            }
            // Disk truth first. A reviewer that finished moments before the
            // process died wrote a complete, validatable result, and throwing
            // that away would charge the person for work they never receive.
            let recovered = match record.scope {
                ReviewScope::Workspace => recover_workspace_result(&coordinator, &record)
                    .await
                    .unwrap_or(false),
                // A plan result cannot be located from the journal, which holds
                // no source path by design, so a plan run is settled as
                // interrupted rather than recovered.
                ReviewScope::Plan => false,
            };
            if !recovered {
                settle_unowned_run(&coordinator, &record, ReviewReason::Interrupted).await;
            }
        }
    }

    release_stale_workspace_cleanups(&coordinator, &user_id).await;

    // Every exported source directory from a previous process epoch is now
    // unreadable by anyone: no reviewer is running and no batch is live. It is
    // a copy of someone's code with no remaining reason to exist, so it goes
    // unconditionally rather than waiting for a lifecycle event that may never
    // come.
    release_settled_batches(&coordinator, &user_id).await;
    let live = coordinator.live_batch_ids();
    capture::discard_orphaned_exports(
        &coordinator.private_roots,
        &live,
        &coordinator.process_epoch,
    );
}
