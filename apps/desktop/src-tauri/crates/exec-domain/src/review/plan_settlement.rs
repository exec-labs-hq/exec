//! Plan-run terminal delivery and raw-output cleanup.

use super::*;

pub(super) type PlanRunResult = Result<(String, Vec<AIReviewCommentPayload>), ReviewReason>;

/// Deliver one run's terminal outcome, then erase everything raw behind it.
///
/// The journal row is retired only after both delivery and cleanup succeed, so
/// a surviving row always means there is still something to finish or erase.
pub(super) async fn settle_plan_run(
    coordinator: &Arc<ReviewCoordinator>,
    batch_id: &str,
    context: &PlanRunContext,
    reviewer: &ReviewerSelection,
    result: PlanRunResult,
) {
    coordinator.forget(&reviewer.run_id);
    let _ = coordinator
        .store
        .set_review_run_delivery_pending(&reviewer.run_id, true);

    let delivered = match &result {
        Ok((verdict, comments)) => ingest_ai_review(
            coordinator.cloud.as_ref(),
            &context.organization_id,
            &context.plan_id,
            &reviewer.run_id,
            &context.plan_revision_id,
            &reviewer.harness_id,
            &reviewer.model_id,
            "succeeded",
            "",
            verdict,
            comments,
            &format!("{}-succeeded", reviewer.run_id),
        )
        .await
        .is_ok(),
        Err(reason) => ingest_ai_review(
            coordinator.cloud.as_ref(),
            &context.organization_id,
            &context.plan_id,
            &reviewer.run_id,
            &context.plan_revision_id,
            &reviewer.harness_id,
            &reviewer.model_id,
            reason.run_state(),
            reason.as_str(),
            "",
            &[],
            &format!("{}-{}", reviewer.run_id, reason.as_str()),
        )
        .await
        .is_ok(),
    };

    // Raw output is never retained past ingestion. It is untrusted and
    // unbounded, and everything worth keeping is already bounded comments.
    let erased = exec::discard_plan_review_output(
        context.root.clone(),
        context.slug.clone(),
        reviewer.run_id.clone(),
    )
    .await;

    // Both, or neither. The row is what remembers that this run still owes the
    // service a terminal state or the disk a deletion, and the next review of
    // this plan sweeps whatever output a failed deletion left behind.
    if delivered && erased {
        let _ = coordinator.store.forget_review_run(&reviewer.run_id);
    }
    emit_review(
        coordinator.events.as_ref(),
        ReviewChanged {
            scope: "plan",
            scope_id: context.plan_id.clone(),
            batch_id: batch_id.to_owned(),
            run_id: Some(reviewer.run_id.clone()),
            phase: "settled",
        },
    );
}
