//! Background publication of complete Goal and Run snapshots.

use std::sync::Arc;

use crate::cloud_api::{goals, CloudGateway};
use crate::store::goals::{ClaimedGoalProjection, GoalProjectionTarget};
use crate::store::Store;

use super::{PassOutcome, GOALS_PER_PASS};

/// Publish bounded durable work. A cloud error only delays this row; it cannot
/// alter or roll back the Goal or Run whose complete state the row describes.
pub async fn outbox_pass(
    gateway: &dyn CloudGateway,
    store: &Arc<Store>,
    user_id: &str,
    organization_id: &str,
) -> PassOutcome {
    for _ in 0..GOALS_PER_PASS {
        let claim_store = store.clone();
        let claim_user = user_id.to_string();
        let claim_organization = organization_id.to_string();
        let claimed = tokio::task::spawn_blocking(move || {
            claim_store.claim_goal_projection(
                &claim_user,
                &claim_organization,
                "goal_projection",
                now_ms(),
            )
        })
        .await;
        let projection = match claimed {
            Ok(Ok(Some(projection))) => projection,
            Ok(Ok(None)) => return Ok(()),
            _ => return Err("goal_projection_claim_failed"),
        };
        let payload = match serde_json::from_str(&projection.payload) {
            Ok(payload) => payload,
            Err(_) => {
                settle_failure(store, &projection, "payload_unreadable", false).await?;
                continue;
            }
        };
        let result = match projection.target {
            GoalProjectionTarget::Goal => {
                goals::publish_goal(
                    gateway,
                    &projection.organization_id,
                    &projection.target_id,
                    payload,
                )
                .await
            }
            GoalProjectionTarget::Run => {
                goals::publish_run(
                    gateway,
                    &projection.organization_id,
                    &projection.goal_id,
                    &projection.target_id,
                    payload,
                )
                .await
            }
        };
        let settle_store = store.clone();
        let settled = tokio::task::spawn_blocking(move || match result {
            Ok(()) => settle_store.acknowledge_goal_projection(&projection, now_ms()),
            Err(error) => settle_store.fail_goal_projection(
                &projection,
                &error.code,
                error.retryable,
                now_ms(),
            ),
        })
        .await;
        if !matches!(settled, Ok(Ok(()))) {
            return Err("goal_projection_settlement_failed");
        }
    }
    Ok(())
}

async fn settle_failure(
    store: &Arc<Store>,
    projection: &ClaimedGoalProjection,
    reason: &str,
    retryable: bool,
) -> PassOutcome {
    let store = store.clone();
    let projection = projection.clone();
    let reason = reason.to_string();
    let settled = tokio::task::spawn_blocking(move || {
        store.fail_goal_projection(&projection, &reason, retryable, now_ms())
    })
    .await;
    matches!(settled, Ok(Ok(())))
        .then_some(())
        .ok_or("goal_projection_settlement_failed")
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
