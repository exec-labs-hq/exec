use std::sync::Arc;

use crate::cloud_api::{loops, CloudGateway};
use crate::reliability::ServiceError;
use crate::store::loops::{ClaimedSync, SyncTarget};
use crate::store::Store;

use super::{PassOutcome, LOOPS_PER_PASS};

/// Publish one projection per pass per claim, until the outbox is empty.
///
/// Failure never touches local execution truth. A Run that cannot be published is
/// still ready, its workspace still exists, and the person can still open it; the
/// only thing missing is what their team can see.
pub async fn outbox_pass(
    gateway: &dyn CloudGateway,
    store: &Arc<Store>,
    user_id: &str,
) -> PassOutcome {
    for _ in 0..LOOPS_PER_PASS {
        let claim_store = store.clone();
        let claim_user = user_id.to_string();
        // Every organization drains, not only the one on screen. Publishing is
        // background work that owes nothing to the current selection.
        let claimed = tokio::task::spawn_blocking(move || {
            claim_store.claim_loop_sync(&claim_user, "sync", now_ms())
        })
        .await;
        let work = match claimed {
            Ok(Ok(Some(work))) => work,
            Ok(Ok(None)) => return Ok(()),
            _ => return Err("outbox_claim_failed"),
        };
        let Ok(payload) = serde_json::from_str::<serde_json::Value>(&work.payload) else {
            // A payload this build cannot parse will never become parseable.
            let store = store.clone();
            let work = work.clone();
            let _ = tokio::task::spawn_blocking(move || {
                store.fail_loop_sync(
                    work.target,
                    &work.target_id,
                    "payload_unreadable",
                    false,
                    now_ms(),
                )
            })
            .await;
            continue;
        };
        let result = match work.target {
            SyncTarget::Loop => {
                loops::publish_loop(gateway, &work.organization_id, &work.target_id, payload).await
            }
            SyncTarget::Run => {
                loops::publish_run(
                    gateway,
                    &work.organization_id,
                    &work.loop_id,
                    &work.target_id,
                    payload,
                )
                .await
            }
        };
        // A publish whose outcome could not be recorded leaves the row
        // claimed until its lease expires. That is safe, and it is also the
        // definition of this pass not having succeeded.
        if !settle_sync(store, work, result).await {
            return Err("outbox_settlement_failed");
        }
    }
    Ok(())
}

async fn settle_sync(
    store: &Arc<Store>,
    work: ClaimedSync,
    result: Result<(), ServiceError>,
) -> bool {
    let store = store.clone();
    let settled = tokio::task::spawn_blocking(move || match result {
        Ok(()) => store.acknowledge_loop_sync(
            work.target,
            &work.target_id,
            work.payload_version,
            now_ms(),
        ),
        Err(error) => {
            // The server's own answer decides. A permanent refusal dead-letters
            // now: retrying a request that has already been refused helps nobody
            // and buries the reason under a wall of attempts.
            let code = bounded_reason(&error.code);
            store.fail_loop_sync(
                work.target,
                &work.target_id,
                &code,
                error.retryable,
                now_ms(),
            )
        }
    })
    .await;
    matches!(settled, Ok(Ok(())))
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Reason codes are stored and shown. Keep them short, lowercase, and free of
/// anything a server might have echoed back.
fn bounded_reason(code: &str) -> String {
    let cleaned: String = code
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '_')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "publish_failed".to_string()
    } else {
        cleaned
    }
}
