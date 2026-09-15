//! Replay and settle unconfirmed plan-review admissions.

use super::*;

/// Restart never resumes a harness session: every recovered run is terminally
/// settled once its durable domain row is known.
pub(super) async fn reconcile_unconfirmed_plan_admissions(
    coordinator: &Arc<ReviewCoordinator>,
    user_id: &str,
) {
    let mut batches: HashMap<String, Vec<RunRecord>> = HashMap::new();
    for record in coordinator
        .store
        .journaled_runs_for_user(user_id)
        .unwrap_or_default()
        .into_iter()
        // Current-epoch admission is still owned by its worker. Replaying it
        // here could make reconciliation terminally settle a batch while that
        // worker is about to create its sessions. Only an earlier process lost
        // its owner and needs recovery.
        .filter(|record| {
            record.scope == ReviewScope::Plan
                && !record.domain_admitted
                && record.process_epoch != coordinator.process_epoch
        })
    {
        batches
            .entry(record.batch_id.clone())
            .or_default()
            .push(record);
    }

    for (batch_id, mut records) in batches {
        records.sort_by_key(|record| record.reviewer_order);
        let Some(admission) = coordinator
            .store
            .plan_review_admission_for_batch(user_id, &batch_id)
            .ok()
            .flatten()
        else {
            // The operation is the authority that ties an intent to a caller.
            // Without it there is no safe service request to replay.
            let _ = coordinator
                .store
                .forget_unconfirmed_plan_review_runs(user_id, &batch_id);
            continue;
        };
        if !records.iter().any(|record| record.remote_admission_started) {
            // The marker commits immediately before network I/O. Its absence
            // proves this process never sent a request, so no service run needs
            // a terminal outcome.
            let settled = coordinator
                .store
                .settle_review_admission(
                    &admission.operation_id,
                    false,
                    Some(ReviewReason::Interrupted.as_str()),
                )
                .unwrap_or(false);
            let _ = coordinator
                .store
                .forget_unconfirmed_plan_review_runs(user_id, &batch_id);
            if settled {
                emit_review(
                    coordinator.events.as_ref(),
                    ReviewChanged {
                        scope: "plan",
                        scope_id: admission.scope_id,
                        batch_id,
                        run_id: None,
                        phase: "failed",
                    },
                );
            }
            continue;
        }

        let Some(first) = records
            .first()
            .and_then(|record| record.settlement.as_ref())
        else {
            let _ = coordinator
                .store
                .forget_unconfirmed_plan_review_runs(user_id, &batch_id);
            continue;
        };
        let organization_id = first.organization_id.clone();
        let plan_revision_id = first.plan_revision_id.clone();
        let payload: Option<Vec<AIReviewBatchReviewer>> = records
            .iter()
            .map(|record| {
                let identity = record.settlement.as_ref()?;
                (identity.organization_id == organization_id
                    && identity.plan_revision_id == plan_revision_id)
                    .then(|| AIReviewBatchReviewer {
                        run_id: record.run_id.clone(),
                        harness_id: identity.harness_id.clone(),
                        model_id: identity.model_id.clone(),
                    })
            })
            .collect();
        let Some(payload) = payload else {
            let _ = coordinator
                .store
                .forget_unconfirmed_plan_review_runs(user_id, &batch_id);
            let _ = coordinator.store.settle_review_admission(
                &admission.operation_id,
                false,
                Some(ReviewReason::Interrupted.as_str()),
            );
            continue;
        };

        match start_ai_review_batch(
            coordinator.cloud.as_ref(),
            &organization_id,
            &admission.scope_id,
            &batch_id,
            &plan_revision_id,
            &payload,
        )
        .await
        {
            Ok(_) => {
                let confirmed = coordinator.store.confirm_plan_review_admission(
                    &admission.operation_id,
                    user_id,
                    &batch_id,
                    records.len(),
                );
                if confirmed.is_err() {
                    continue;
                }
                let reason = if records.iter().any(|record| record.stop_requested)
                    || admission.reason_code.as_deref() == Some(ReviewReason::Stopped.as_str())
                {
                    ReviewReason::Stopped
                } else {
                    ReviewReason::Interrupted
                };
                for mut record in records {
                    record.domain_admitted = true;
                    settle_unowned_run(coordinator, &record, reason).await;
                }
            }
            Err(error) if error.retryable => {}
            Err(_) => {
                let _ = coordinator
                    .store
                    .forget_unconfirmed_plan_review_runs(user_id, &batch_id);
                let _ = coordinator.store.settle_review_admission(
                    &admission.operation_id,
                    false,
                    Some(ReviewReason::InputMismatch.as_str()),
                );
            }
        }
    }
}
