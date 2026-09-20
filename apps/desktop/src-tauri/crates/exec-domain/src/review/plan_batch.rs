//! Plan-review batch preparation and launch.

use super::*;

/// admission first, so no path can leave a person watching an operation that
/// will never answer.
pub(crate) async fn drive_plan_batch(
    coordinator: Arc<ReviewCoordinator>,
    operation_id: String,
    batch_id: String,
    mut context: PlanRunContext,
    reviewers: Vec<ReviewerSelection>,
) {
    let _ = coordinator
        .store
        .mark_review_admission_preparing(&operation_id);

    let fail = |reason: ReviewReason| {
        let _ =
            coordinator
                .store
                .settle_review_admission(&operation_id, false, Some(reason.as_str()));
        emit_review(
            coordinator.events.as_ref(),
            ReviewChanged {
                scope: "plan",
                scope_id: context.plan_id.clone(),
                batch_id: batch_id.clone(),
                run_id: None,
                phase: "failed",
            },
        );
    };

    // One preparation for the whole batch: every reviewer reads the same
    // immutable revision, so the input identity is resolved once and each run
    // is validated against that one answer.
    let prepared = match exec::prepare_plan_review_output(
        context.root.clone(),
        context.slug.clone(),
        reviewers[0].run_id.clone(),
    )
    .await
    {
        Ok(prepared) => prepared,
        Err(_) => return fail(ReviewReason::InputMismatch),
    };
    if prepared.plan_revision_id != context.plan_revision_id {
        // The plan was confirmed again between the click and this moment. The
        // person asked to review something that is no longer current.
        return fail(ReviewReason::InputMismatch);
    }
    context.plan_digest = prepared.plan_digest;

    // Persist the complete, ordered intent before crossing into the service.
    // If that call succeeds but its response is lost, restart has exactly the
    // same idempotency key and reviewer set to replay - not a guessed run.
    let records: Vec<RunRecord> = reviewers
        .iter()
        .enumerate()
        .map(|(index, reviewer)| RunRecord {
            run_id: reviewer.run_id.clone(),
            batch_id: batch_id.clone(),
            user_id: context.user_id.clone(),
            scope: ReviewScope::Plan,
            scope_id: context.plan_id.clone(),
            reviewer_order: index as i64,
            output_path_relative: format!("{}.json", reviewer.run_id),
            process_epoch: coordinator.process_epoch.clone(),
            remote_admission_started: false,
            domain_admitted: false,
            stop_requested: false,
            settlement: Some(PlanSettlementIdentity {
                organization_id: context.organization_id.clone(),
                plan_revision_id: context.plan_revision_id.clone(),
                harness_id: reviewer.harness_id.clone(),
                model_id: reviewer.model_id.clone(),
            }),
        })
        .collect();
    if coordinator
        .store
        .record_plan_review_admission_runs(&records)
        .is_err()
    {
        return fail(ReviewReason::Interrupted);
    }

    let payload: Vec<AIReviewBatchReviewer> = reviewers
        .iter()
        .map(|reviewer| AIReviewBatchReviewer {
            run_id: reviewer.run_id.clone(),
            harness_id: reviewer.harness_id.clone(),
            model_id: reviewer.model_id.clone(),
        })
        .collect();
    if !coordinator
        .store
        .begin_plan_remote_admission(&operation_id, &context.user_id, &batch_id)
        .unwrap_or(false)
    {
        // Sign-out or recovery settled the operation before native began the
        // network request. No service batch can exist, so the intent is safe
        // to erase without manufacturing a compatibility run.
        let _ = coordinator
            .store
            .forget_unconfirmed_plan_review_runs(&context.user_id, &batch_id);
        return;
    }
    let detail = match start_ai_review_batch(
        coordinator.cloud.as_ref(),
        &context.organization_id,
        &context.plan_id,
        &batch_id,
        &context.plan_revision_id,
        &payload,
    )
    .await
    {
        Ok(detail) => detail,
        // A refused submission and an unreachable service are different
        // problems with different recovery. Telling someone their revision did
        // not match when the network was simply down sends them to start a new
        // review that will fail the same way.
        // The request may have committed even though the response did not.
        // Keep the submitted intent and let reconciliation replay this exact
        // idempotency key; declaring it failed would hide a real service run.
        Err(error) if error.retryable => return,
        Err(_) => {
            let _ = coordinator
                .store
                .forget_unconfirmed_plan_review_runs(&context.user_id, &batch_id);
            return fail(ReviewReason::InputMismatch);
        }
    };
    let limits = comment_limits(&detail, &reviewers);

    // Result documents from runs that were settled without their own task -
    // a Stop while queued, or a process that died - cannot be located from the
    // journal, which holds no source path. This is the one place that knows the
    // directory, so it erases them and retires the rows that were waiting on it.
    let keep: Vec<String> = reviewers
        .iter()
        .map(|reviewer| reviewer.run_id.clone())
        .collect();
    for run_id in
        exec::discard_foreign_plan_review_outputs(context.root.clone(), context.slug.clone(), keep)
            .await
    {
        let _ = coordinator.store.forget_review_run(&run_id);
    }

    // Confirming the service batch and answering the local admission commit as
    // one SQLite transaction. A sign-out either sees no service request yet,
    // or finds durable run records it can settle.
    let admitted = match coordinator.store.confirm_plan_review_admission(
        &operation_id,
        &context.user_id,
        &batch_id,
        reviewers.len(),
    ) {
        Ok(admitted) => admitted,
        // The service batch exists, but the local confirmation did not commit.
        // Its submitted intent remains durable and recovery will replay it.
        Err(_) => return,
    };
    if !admitted {
        for reviewer in &reviewers {
            settle_plan_run(
                &coordinator,
                &batch_id,
                &context,
                reviewer,
                Err(ReviewReason::Stopped),
            )
            .await;
        }
        return;
    }
    emit_review(
        coordinator.events.as_ref(),
        ReviewChanged {
            scope: "plan",
            scope_id: context.plan_id.clone(),
            batch_id: batch_id.clone(),
            run_id: None,
            phase: "admitted",
        },
    );

    for (index, reviewer) in reviewers.into_iter().enumerate() {
        let mut run_context = context.clone();
        run_context.relative_path = format!(
            ".exec/goals/{}/reviews/{}.json",
            run_context.slug, reviewer.run_id
        );
        let coordinator = coordinator.clone();
        let batch_id = batch_id.clone();
        let limit = limits[index];
        let stop_requested = coordinator
            .store
            .journaled_runs_for_user(&run_context.user_id)
            .ok()
            .and_then(|records| {
                records
                    .into_iter()
                    .find(|record| record.run_id == reviewer.run_id)
            })
            .is_some_and(|record| record.stop_requested);
        if stop_requested {
            tokio::spawn(async move {
                settle_plan_run(
                    &coordinator,
                    &batch_id,
                    &run_context,
                    &reviewer,
                    Err(ReviewReason::Stopped),
                )
                .await;
            });
            continue;
        }
        // Registered before the task exists, so a Stop pressed during session
        // admission is already waiting when the run reaches its turn.
        let (stop_tx, stop_rx) = oneshot::channel();
        coordinator.register(&reviewer.run_id, &batch_id, &run_context.user_id, stop_tx);
        tokio::spawn(async move {
            drive_plan_run(coordinator, batch_id, run_context, reviewer, limit, stop_rx).await;
        });
    }
}
