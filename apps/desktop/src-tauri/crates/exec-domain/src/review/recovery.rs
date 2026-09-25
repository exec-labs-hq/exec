//! Top-level restart reconciliation for review state.

use super::*;

/// Answer or erase everything an earlier process epoch left open.
///
/// Two rules make this safe to run at any time. Nothing from an earlier epoch
/// is live, so no session has to be probed. And every settlement is a
/// compare-and-set in its owning store, so reconciling a run that already
/// settled changes nothing.
pub async fn reconcile(coordinator: Arc<ReviewCoordinator>, user_id: String) {
    if let Ok(pending) = coordinator.store.unsettled_review_admissions(&user_id) {
        for record in pending {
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
                        scope: "workspace",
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
            // Disk truth first. A reviewer that finished moments before the
            // process died wrote a complete, validatable result, and throwing
            // that away would charge the person for work they never receive.
            let recovered = recover_workspace_result(&coordinator, &record)
                .await
                .unwrap_or(false);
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
